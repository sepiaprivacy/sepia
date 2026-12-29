// The case of one person as two linked graphs, and the queue its jobs are claimed from.
//
// Graph 1, what is known: `case_facts`, and in `case_fact_links` which listing showed a fact and which verdict used it.
// Graph 2, what was tried: `case_intents`, each with its parent, reason, limits, holder and result, and in
// `case_submissions` every time something may have been sent in the person's name.
//
// No policy: which work is worth doing is @sepia/core (`frontier`), whether a fact is proven is its `factProves`. What
// is kept here are the limits that must hold whoever asks and whatever crashes:
//   - nothing is written for a profile that is being deleted;
//   - the same work is there once, recognised by a keyed hash;
//   - a job has one holder at a time, and a holder that lost it can write nothing;
//   - one visit at a time per site, over all customers;
//   - nothing is claimed for a paused or stopped person, and nothing is sent in the person's name without their signature,
//     which is read again in the transaction that hands out the submission key;
//   - a submission whose end nobody saw is never repeated until a look has settled it.
//
// Locks are always taken in this order: the customer's row, the person's case lock, then intents and facts.

import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, or, sql, type SQL } from 'drizzle-orm'
import type { CaseChooser, CaseEvidence, CaseFactKind, CaseFactRole, CaseFactStanding, CaseGoal, CaseIntentKind, CaseIntentStatus, CaseJobKind, MatchVerdict, SubmissionState } from '@sepia/contracts'
import { nameParts, normalizeText, parsePlace, WEB, type Direction, type MissingFact, type UsedFact, type WebQuery } from '@sepia/core'
import type { Db } from './client.ts'
import type { Cipher } from './crypto.ts'
import type { ListingDetails } from './people-search.ts'
import { spentUnder } from './spend.ts'
import { caseFactLinks, caseFacts, caseIntents, caseSubmissions, customers, formRuns, messages, peopleSearchAttempts, peopleSearchListings, peopleSearchOptOuts, spend, tasks } from './schema.ts'

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

// ───────────── graph 1 ─────────────

/** `region` only for a city. */
export interface FactValue {
  kind: CaseFactKind
  role?: CaseFactRole | null
  text: string
  region?: string | null
}

export interface FactSourceRecord {
  listingId: string
  /** Null when the listing is gone. */
  siteId: string | null
  /** The person said the listing is theirs. */
  approved: boolean
  attemptId: string | null
  pageHash: string | null
  /** Null once retention emptied it. */
  quote: string | null
  at: number
}

export interface FactRecord {
  id: string
  kind: CaseFactKind
  role: CaseFactRole | null
  standing: CaseFactStanding
  /** Null on a rejected fact. */
  text: string | null
  region: string | null
  sources: FactSourceRecord[]
  /** Listings whose verdict rests on it. */
  usedBy: string[]
  createdAt: number
  updatedAt: number
}

/** A fact without its value: safe to show the lead. */
export interface FactOutline {
  id: string
  kind: CaseFactKind
  role: CaseFactRole | null
  standing: CaseFactStanding
  /** Sites whose listing showed it. */
  siteIds: string[]
}

export interface VerdictInput {
  /** `no`: only what it rests on is kept here. Hide the listing with `ruleOut` first. */
  verdict: MatchVerdict
  score: number
  reasons: string[]
  facts: UsedFact[]
  missing: MissingFact[]
  /** Which facts of the case it rests on. */
  uses: { factId: string; effect: UsedFact['effect'] }[]
  /** When the facts it was judged with were read. A fact that changed since leaves the listing to be judged again. */
  readAt: number
}

// ───────────── graph 2 ─────────────

export interface IntentLimits {
  /** Times it may be tried in all. */
  attempts?: number
  /** Model dollars over all its tries. */
  usd?: number
  /** How long one try may run. */
  seconds?: number
  /** Not started after this. */
  deadlineAt?: number
}
export const INTENT_LIMITS = { attempts: 2, seconds: 600 } as const

export interface NewIntent {
  /** From `frontier()`. Its ids are checked against the case before anything is stored. */
  direction: Pick<Direction, 'key' | 'kind' | 'reason' | 'siteId' | 'nameId' | 'cityId' | 'listingId' | 'needsModel' | 'rank'>
  /** For `web_search`: the query, as ids. */
  query?: WebQuery
  chosenBy: CaseChooser
  /** The chooser's own words. Encrypted. */
  why?: string
  parentId?: string | null
  limits?: IntentLimits
  /** Not before this time. */
  runAfter?: number
}

/**
 * `repeat`: it is there already, or was judged not worth it (`id` is that one). `unknown`: it names a fact, listing or
 * parent this case does not have. `full`: the person has as many jobs waiting and running as allowed.
 */
export interface AddedIntent {
  key: string
  result: 'added' | 'repeat' | 'unknown' | 'full'
  id: string | null
}

export interface IntentRecord {
  id: string
  shadow: boolean
  parentId: string | null
  kind: CaseIntentKind | null
  goal: boolean
  siteId: string | null
  listingId: string | null
  nameId: string | null
  cityId: string | null
  /** The frontier's key: `FrontierCase.taken` is made of those that wait, run or were dropped. */
  key: string | null
  query: WebQuery | null
  repeats: number
  chosenBy: CaseChooser
  reason: string
  status: CaseIntentStatus
  rank: number
  limits: { attempts: number; usd: number | null; seconds: number; deadlineAt: number | null }
  attempts: number
  runAfter: number
  outcome: string | null
  evidence: CaseEvidence | null
  costUsd: number
  createdAt: number
  updatedAt: number
  finishedAt: number | null
}
/** With what is encrypted: the chooser's words, and what came of it. */
export interface IntentDetailRecord extends IntentRecord {
  why: string | null
  detail: unknown
}

export interface ClaimedIntent extends IntentRecord {
  userId: string
  kind: CaseJobKind
  /** Proves who holds it. Every later call needs it. */
  token: string
  leaseUntil: number
  /** What is left of its dollars. Null: no limit of its own. */
  leftUsd: number | null
}

export interface ClaimOptions {
  /** Who claims, for the operator: a process name. */
  worker: string
  leaseMs: number
  /** Only this job. */
  id?: string
  userId?: string
  kinds?: readonly CaseJobKind[]
  /** False: only jobs that need no model. */
  allowModel?: boolean
  /** Jobs of one person that may run at once. */
  perPerson?: number
}

export type StopWhy = 'consent_withdrawn' | 'not_theirs' | 'listing_gone' | 'fact_withdrawn' | 'paused' | 'deleting' | 'goal_closed' | 'too_late' | 'switched_off' | 'web_search_declined' | 'yes_taken_back'

export interface IntentResult {
  /**
   * `retry`: try again at `retryAt` while tries and dollars are left, else `failed`. `put_back`: our side was busy and
   * nothing was started, so it does not count as a try. A job that may have sent something is never tried again: it ends as
   * `failed`, and so does one that says `done` while nobody knows whether it went out.
   */
  status: 'done' | 'failed' | 'refused' | 'retry' | 'put_back'
  /** A fixed word. */
  outcome: string
  /** What proves it. `done` needs one. */
  evidence?: CaseEvidence
  /** Encrypted. */
  detail?: unknown
  costUsd?: number
  retryAt?: number
  /** How the submission it began ended. Left out after one was begun, it counts as unclear. */
  submission?: Exclude<SubmissionState, 'begun'>
}

export type SubmissionRefusal =
  /** Somebody else holds the job now, or its lease ran out. */
  | 'lost'
  /** No signature, withdrawn, paused, stopped by the person, or being deleted. */
  | 'no_consent'
  /** The job was called off while it ran, or the yes to its listing was taken back. */
  | 'stopped'
  /** An earlier one for the same thing is open, or nobody knows how it ended. */
  | 'unsettled'
  /** The same was sent less than `SUBMIT_GAP_MS` ago. */
  | 'just_sent'
  /** This kind of job sends nothing. */
  | 'sends_nothing'

export interface SubmissionRecord {
  key: string
  intentId: string
  kind: CaseIntentKind
  siteId: string
  listingId: string | null
  state: SubmissionState
  begunAt: number
  settledAt: number | null
  evidence: CaseEvidence | null
}

/** A job whose holder disappeared. `mayHaveSent`: something may have gone out, so look before anything else. */
export interface RecoveredIntent {
  id: string
  userId: string
  kind: CaseIntentKind | null
  siteId: string | null
  listingId: string | null
  result: 'queued' | 'failed'
  mayHaveSent: boolean
}

/** Two sends of one thing are at least this far apart: a second one within a day only annoys the site. */
export const SUBMIT_GAP_MS = 20 * 3_600_000
const MAX_PUT_BACK = 20

/** Jobs that open pages on the site, and jobs that act in the person's name. Decided here, not by whoever adds the job. */
const VISITS: ReadonlySet<string> = new Set<CaseJobKind>(['confirm_link', 'opt_out', 'recheck', 'open_listing', 'search_site', 'web_search'])
const ACTS: ReadonlySet<string> = new Set<CaseJobKind>(['confirm_link', 'opt_out', 'send_letter'])

const LIVE: CaseIntentStatus[] = ['open', 'queued', 'running']
const THERE: CaseIntentStatus[] = [...LIVE, 'dropped']

export interface CaseHealth {
  /** Jobs by site, kind, how they ended and what for. Shadow choices are apart. */
  jobs: { siteId: string | null; kind: CaseIntentKind | null; status: CaseIntentStatus; outcome: string | null; shadow: boolean; n: number; usd: number }[]
  /** Submissions nobody has settled, and since when. */
  unsettled: number
  oldestUnsettledAt: number | null
  /** Cards with a step only the person can take, not answered yet. */
  handOvers: { kind: 'removal' | 'search'; waiting: number; oldestAt: number | null }[]
  /** People it worked for, and what searching, choosing, checking and opt-outs cost for them. */
  cost: { cases: number; usd: number; leadUsd: number }
}

export interface CaseStore {
  // facts
  /**
   * The facts the person gives now, all of them, the most important first (the legal name before the others). New ones are added; one no longer given falls back to a lead when a listing
   * shows it, and is deleted when none does. Returns the listings to judge again.
   */
  syncGivenFacts(userId: string, facts: readonly FactValue[]): Promise<{ facts: FactRecord[]; judgeAgain: string[] }>
  /**
   * Facts code found word for word on a listing's saved page. A new one is a lead. One the person rejected stays rejected and
   * gets no link. Nothing is kept from a listing that is gone or that is not theirs.
   */
  addListingFacts(userId: string, listingId: string, facts: readonly (FactValue & { quote?: string })[], from?: { attemptId?: string; pageHash?: string | null }): Promise<{ id: string; standing: CaseFactStanding; created: boolean }[]>
  /** In the order they were learned. */
  listFacts(userId: string): Promise<FactRecord[]>
  /** The facts without a value: nothing is decrypted. */
  factOutlines(userId: string): Promise<FactOutline[]>
  /**
   * `proven` or `lead`, as `factProves` says; `given`: the person confirmed it; `rejected`: they said it is not theirs, and its
   * value and sources are forgotten. A rejected fact stays rejected, and what the person gave is theirs to take back
   * (`syncGivenFacts`). False: nothing changed.
   */
  setFactStanding(userId: string, factId: string, standing: CaseFactStanding): Promise<boolean>
  /** Keeps a verdict with the facts it rests on. A listing that was answered keeps its answer. False: the listing is gone. */
  saveVerdict(userId: string, listingId: string, v: VerdictInput): Promise<boolean>
  /** Listings whose verdict rests on a fact that changed since. */
  listingsToJudge(userId: string): Promise<string[]>

  // goals and jobs
  /** The searches still planned for a goal that is open, kept encrypted on it (`IntentDetailRecord.detail`). They are gone when it closes. */
  planGoal(userId: string, id: string, plan: unknown): Promise<void>
  /** Opens a goal, or finds the open one: one per kind, and per listing where it is about one. */
  openGoal(userId: string, g: { kind: CaseGoal; listingId?: string | null; chosenBy?: CaseChooser; reason?: string; why?: string }): Promise<string>
  /** `done` needs evidence. Its waiting jobs are called off with it. */
  closeGoal(userId: string, id: string, r: { status: 'done'; outcome: string; evidence: CaseEvidence } | { status: 'dropped'; outcome: string; why?: string }): Promise<boolean>
  /** Adds jobs, best first. `maxLive`: jobs of this person that may wait and run at once. `shadow`: only written down. */
  addIntents(userId: string, list: readonly NewIntent[], opts?: { maxLive?: number; shadow?: boolean }): Promise<AddedIntent[]>
  /** A job code did not allow, with why, so the lead can try something else. Asked for again, the same row counts it. */
  refuseIntent(userId: string, r: { key: string; kind?: CaseJobKind; siteId?: string; why?: string; chosenBy: CaseChooser; outcome: string; parentId?: string | null; shadow?: boolean }): Promise<{ id: string; repeats: number }>
  /** Judged not worth it: not run and not offered again, until `reviveDirection`. */
  dropDirection(userId: string, i: NewIntent): Promise<AddedIntent>
  reviveDirection(userId: string, id: string): Promise<boolean>
  /** How a shadow choice would have done. */
  settleShadow(userId: string, id: string, r: { good: boolean; outcome: string }): Promise<boolean>
  /** Newest first, without the encrypted texts: safe to show the lead. */
  intentOutlines(userId: string, opts?: { limit?: number; statuses?: readonly CaseIntentStatus[]; shadow?: boolean }): Promise<IntentRecord[]>
  /** Everything, oldest first (export). */
  listIntents(userId: string, opts?: { /** Only what waits or runs, and what changed since then. */ since?: number }): Promise<IntentDetailRecord[]>

  // running them
  /** The next job, held for `leaseMs`. Null: nothing may start now. Two workers never get the same one. */
  claimIntent(o: ClaimOptions): Promise<ClaimedIntent | null>
  /** Keeps the job. `stop`: end at the next step. `lost`: somebody else has it, write nothing. */
  renewIntent(id: string, token: string, leaseMs: number): Promise<{ state: 'ok' } | { state: 'stop'; why: string } | { state: 'lost' }>
  /**
   * Right before a form, link or letter goes out. Reads the person's consent in the same transaction. The key goes to the
   * browser service as `jobKey`; asked again by the same try it is the same key.
   */
  beginSubmission(id: string, token: string): Promise<{ ok: true; key: string } | { ok: false; why: SubmissionRefusal }>
  /**
   * Sets money aside for one model search, right before it: allowed when what was spent under `ref`, what other running jobs of
   * this person have set aside or are about to cost, and this search fit into `limitUsd`. Forms and links of removals count and are never asked. A search is counted as dear as the dearest under `ref`, and at
   * least `searchUsd`. Asked again by the same job (a second try) it replaces its own. `busy`: another job holds the rest for now.
   */
  reserveUsd(id: string, token: string, o: { ref: string; searchUsd: number; limitUsd: number }): Promise<'ok' | 'busy' | 'none'>
  /** False: the job is not this holder's any more, and nothing was written. */
  finishIntent(id: string, token: string, r: IntentResult): Promise<boolean>
  /** Puts back or ends jobs whose lease ran out, and calls off those past their deadline. Run it often. */
  recoverIntents(): Promise<RecoveredIntent[]>
  /** Calls off waiting jobs and tells running ones to end. `acting`: only those that act in the person's name. */
  stopIntents(userId: string, o: { why: StopWhy; acting?: boolean; listingId?: string }): Promise<{ stopped: number; asked: number }>
  /**
   * Calls off everything of everybody: the investigator was switched off. `workersGone`: whoever ran a job is no more, so it is ended by the
   * next `recoverIntents`. Without it running jobs are told to end, and each writes down itself how it did.
   */
  stopAllIntents(why: StopWhy, o?: { workersGone?: boolean }): Promise<{ stopped: number; asked: number }>
  /** People with an approved listing that may need a step now: an opt-out to send, or one out whose page has not been seen gone. */
  removalsUnderWay(): Promise<string[]>
  /** Submissions that are open or unclear, oldest first. */
  unsettledSubmissions(userId: string): Promise<SubmissionRecord[]>
  /** A look showed how an unclear one ended. False: it was settled already. */
  settleSubmission(userId: string, key: string, state: 'sent' | 'not_sent', evidence: CaseEvidence): Promise<boolean>
  listSubmissions(userId: string): Promise<SubmissionRecord[]>

  // upkeep
  /** The end of a round: what its jobs saw of people who are not this person goes. `since`: when the round began. */
  forgetDetails(userId: string, since: number): Promise<number>
  /** Work judged not worth it before `before` may be offered again: a new round is a new look. */
  reviveDropped(userId: string, before: number): Promise<number>
  /**
   * Retention: empties the words quoted from pages and the texts of ended jobs older than `before`, deletes shadow choices
   * from before it, and forgets facts whose listing is gone.
   */
  forgetCaseTexts(before: number): Promise<{ texts: number; shadow: number; facts: number }>
  /** Over all customers: counts and money only. */
  caseHealth(since: number): Promise<CaseHealth>
  /** Part of profile deletion (same transaction). */
  deleteCase(tx: Pick<Db, 'delete' | 'select'>, userId: string): Promise<Record<string, number>>
}

const newId = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, '')}`

/** Readable columns take fixed words only, so no name can end up in one. */
const word = (s: string): string => {
  if (!/^[a-z][a-z0-9_]{0,59}$/.test(s)) throw new Error('a reason or outcome must be a fixed word')
  return s
}
const toMicro = (usd: number) => (Number.isFinite(usd) ? Math.max(0, Math.round(usd * 1_000_000)) : 0)

/** A value as it is compared: the same fact written in two ways is one fact. Null when there is nothing to compare. */
export function normalizeFact(f: Pick<FactValue, 'kind' | 'text' | 'region'>): string | null {
  const text = f.text.trim()
  switch (f.kind) {
    case 'city': {
      const p = parsePlace(f.region ? `${text}, ${f.region}` : text)
      return p.city ? `${p.city}|${p.state ?? normalizeText(f.region ?? '')}` : null
    }
    case 'phone': {
      const d = text.replace(/\D/g, '').slice(-10)
      return d.length >= 7 ? d : null
    }
    case 'birth_year':
      return /^\d{4}$/.test(text) ? text : null
    case 'relative': {
      // First and last name, as the matcher compares relatives.
      const p = nameParts(text)
      return p ? `${p.first} ${p.last.join('')}` : normalizeText(text) || null
    }
    case 'email':
      return text.toLowerCase() || null
    default:
      return normalizeText(text) || null
  }
}

/** One person's case changes one transaction at a time. */
export const lockCase = (tx: Pick<Db, 'execute'>, userId: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`case|${userId}`}, 0))`)

/** Calls off jobs in the caller's transaction. */
async function stopWhere(tx: Pick<Db, 'update'>, where: SQL | undefined, why: StopWhy, t: number): Promise<{ stopped: number; asked: number }> {
  const stopped = await tx.update(caseIntents).set({ status: 'stopped', outcome: why, updatedAt: t, finishedAt: t }).where(and(where, inArray(caseIntents.status, ['queued', 'open']))).returning({ id: caseIntents.id })
  // Somebody else's listing outweighs any other reason: nothing that was seen of it may be kept (`finishIntent`).
  const fresh = why === 'not_theirs' || why === 'listing_gone' ? undefined : isNull(caseIntents.stopWhy)
  const asked = await tx.update(caseIntents).set({ stopWhy: why, updatedAt: t }).where(and(where, eq(caseIntents.status, 'running'), fresh)).returning({ id: caseIntents.id })
  return { stopped: stopped.length, asked: asked.length }
}

/** For `updateCustomer`: in the transaction that withdraws the consent, so no job outlives it. */
export async function stopForConsent(tx: Pick<Db, 'update' | 'execute'>, userId: string, scope: 'all' | 'acting', why: StopWhy, t: number): Promise<void> {
  await lockCase(tx, userId)
  await stopWhere(tx, and(eq(caseIntents.userId, userId), scope === 'acting' ? eq(caseIntents.acts, true) : undefined), why, t)
}

/**
 * For whatever takes back the yes to a listing, in its transaction and before the listing changes: what waits for it is called off,
 * and what runs is told to end before anything goes out.
 */
export async function stopForListing(tx: Pick<Db, 'update' | 'execute'>, userId: string, listingId: string, t: number): Promise<void> {
  await lockCase(tx, userId)
  await stopWhere(tx, and(eq(caseIntents.userId, userId), eq(caseIntents.listingId, listingId), eq(caseIntents.shadow, false)), 'yes_taken_back', t)
}

/** For `saveSearchHints`: in the transaction that keeps their no to search engines, so no query outlives it. */
export async function stopWebSearches(tx: Pick<Db, 'update' | 'execute'>, userId: string, t: number): Promise<void> {
  await lockCase(tx, userId)
  await stopWhere(tx, and(eq(caseIntents.userId, userId), eq(caseIntents.kind, 'web_search')), 'web_search_declined', t)
}

/** Listings to be judged again: those whose verdict used one of these facts. */
async function markUsers(tx: Tx, userId: string, factIds: readonly string[], t: number): Promise<string[]> {
  if (!factIds.length) return []
  const used = await tx.selectDistinct({ id: caseFactLinks.listingId }).from(caseFactLinks).where(and(eq(caseFactLinks.userId, userId), eq(caseFactLinks.relation, 'used'), inArray(caseFactLinks.factId, [...factIds])))
  return markListings(tx, userId, inArray(peopleSearchListings.id, used.map((r) => r.id)), t)
}
async function markListings(tx: Tx, userId: string, where: SQL, t: number): Promise<string[]> {
  const rows = await tx.update(peopleSearchListings).set({ judgeAgainAt: t }).where(and(eq(peopleSearchListings.userId, userId), ne(peopleSearchListings.status, 'rejected'), where)).returning({ id: peopleSearchListings.id })
  return rows.map((r) => r.id)
}
/** A new or stronger fact may settle what nobody has answered yet. */
const unanswered = and(eq(peopleSearchListings.status, 'found'), isNull(peopleSearchListings.approvedAt))!

/**
 * What the case holds because of these listings goes with them: they were somebody else's, or nobody answered in time.
 * Their links go, and every fact that no other listing shows and the person did not give. Jobs about them are called off,
 * and the texts of ended ones emptied.
 */
export async function forgetListingsInCase(db: Db, userId: string, listingIds: readonly string[], why: StopWhy, t: number): Promise<number> {
  if (!listingIds.length) return 0
  const ids = [...listingIds]
  return db.transaction(async (tx) => {
    await lockCase(tx, userId)
    const mine = and(eq(caseFactLinks.userId, userId), inArray(caseFactLinks.listingId, ids))
    const links = await tx.delete(caseFactLinks).where(mine).returning({ factId: caseFactLinks.factId, relation: caseFactLinks.relation })
    const shown = [...new Set(links.filter((l) => l.relation === 'shown').map((l) => l.factId))]
    let gone = 0
    if (shown.length) {
      const found = and(eq(caseFacts.userId, userId), inArray(caseFacts.id, shown), inArray(caseFacts.standing, ['lead', 'proven']))
      const orphans = (await tx.select({ id: caseFacts.id }).from(caseFacts).where(and(found, sql`not exists (select 1 from case_fact_links l where l.fact_id = ${caseFacts.id} and l.relation = 'shown')`))).map((r) => r.id)
      gone = await deleteFacts(tx, userId, orphans, t)
      // One that was proven with their help has to earn it again.
      const weaker = await tx.update(caseFacts).set({ standing: 'lead', updatedAt: t }).where(and(found, eq(caseFacts.standing, 'proven'))).returning({ id: caseFacts.id })
      await markUsers(tx, userId, weaker.map((r) => r.id), t)
    }
    const jobs = and(eq(caseIntents.userId, userId), inArray(caseIntents.listingId, ids))
    await stopWhere(tx, jobs, why, t)
    await tx.update(caseIntents).set({ why: null, detail: null, evidenceKind: null, evidenceId: null }).where(and(jobs, ne(caseIntents.status, 'running')))
    return gone
  })
}

/** Deletes facts, marks the verdicts that used them and calls off jobs that would search with them. */
async function deleteFacts(tx: Tx, userId: string, ids: readonly string[], t: number): Promise<number> {
  if (!ids.length) return 0
  await markUsers(tx, userId, ids, t)
  await stopFactJobs(tx, userId, ids, t)
  return (await tx.delete(caseFacts).where(and(eq(caseFacts.userId, userId), inArray(caseFacts.id, [...ids]))).returning({ id: caseFacts.id })).length
}
const stopFactJobs = (tx: Tx, userId: string, ids: readonly string[], t: number) =>
  stopWhere(tx, and(eq(caseIntents.userId, userId), or(inArray(caseIntents.nameId, [...ids]), inArray(caseIntents.cityId, [...ids]))), 'fact_withdrawn', t)

export function createCaseStore(db: Db, cipher: Cipher, now: () => number, opts: {
  /** False only where the person runs Sepia for themselves: nothing has to be signed. A withdrawal still counts. */
  signatureNeeded: boolean
  /** The error for a profile that is being deleted or gone. */
  gone: () => Error
}): CaseStore {
  const encText = (v: string | null | undefined) => (v ? cipher.encrypt(v) : null)
  const encJson = (v: unknown) => (v === undefined || v === null ? null : cipher.encrypt(JSON.stringify(v)))
  const decJson = <T>(v: string): T => JSON.parse(cipher.decrypt(v)) as T
  const valueKey = (userId: string, kind: CaseFactKind, normal: string) => cipher.digest(`fact|${userId}|${kind}|${normal}`)

  /** Changes one person's case. Refused while their data is being deleted: the lock makes the deletion wait, or us see it. */
  const change = <T>(userId: string, run: (tx: Tx) => Promise<T>): Promise<T> =>
    db.transaction(async (tx) => {
      const [c] = await tx.select({ status: customers.status }).from(customers).where(eq(customers.userId, userId)).for('share')
      if (!c || c.status === 'deleting') throw opts.gone()
      await lockCase(tx, userId)
      return run(tx)
    })

  const signed = opts.signatureNeeded ? sql`coalesce(jsonb_typeof(c.authorization) = 'object', false)` : sql`true`
  /** May work go on for this person (`c`: the customer's row, `i`: the job)? */
  const allowed = sql`c.status in ('onboarding', 'active') and c.stopped_by_person_at is null and (not i.acts or (c.authorization_revoked_at is null and ${signed}))`

  const toFact = (r: Omit<typeof caseFacts.$inferSelect, 'seq'>, sources: FactSourceRecord[], usedBy: string[]): FactRecord => {
    const v = r.value ? decJson<{ text: string; region?: string }>(r.value) : null
    return { id: r.id, kind: r.kind, role: r.role, standing: r.standing, text: v?.text ?? null, region: v?.region ?? null, sources, usedBy, createdAt: r.createdAt, updatedAt: r.updatedAt }
  }
  const evidenceOf = (r: { evidenceKind: CaseEvidence['kind'] | null; evidenceId: string | null }): CaseEvidence | null => (r.evidenceKind && r.evidenceId ? { kind: r.evidenceKind, id: r.evidenceId } : null)
  const toIntent = (r: Omit<typeof caseIntents.$inferSelect, 'why' | 'detail'>): IntentRecord => ({
    id: r.id,
    shadow: r.shadow,
    parentId: r.parentId,
    kind: r.kind,
    goal: r.isGoal,
    siteId: r.siteId,
    listingId: r.listingId,
    nameId: r.nameId,
    cityId: r.cityId,
    key: r.directionKey,
    query: r.query,
    repeats: r.repeats,
    chosenBy: r.chosenBy,
    reason: r.reason,
    status: r.status,
    rank: r.rank,
    limits: { attempts: r.maxAttempts, usd: r.maxMicroUsd === null ? null : r.maxMicroUsd / 1_000_000, seconds: r.maxSeconds, deadlineAt: r.deadlineAt },
    attempts: r.attempts,
    runAfter: r.runAfter,
    outcome: r.outcome,
    evidence: evidenceOf(r),
    costUsd: r.costMicros / 1_000_000,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    finishedAt: r.finishedAt,
  })
  const toSubmission = (r: typeof caseSubmissions.$inferSelect): SubmissionRecord => ({ key: r.key, intentId: r.intentId, kind: r.kind, siteId: r.siteId, listingId: r.listingId, state: r.state, begunAt: r.begunAt, settledAt: r.settledAt, evidence: evidenceOf(r) })

  async function readFacts(q: Pick<Db, 'select'>, userId: string): Promise<FactRecord[]> {
    const rows = await q.select().from(caseFacts).where(eq(caseFacts.userId, userId)).orderBy(asc(caseFacts.seq))
    const links = await q
      .select({ l: caseFactLinks, siteId: peopleSearchListings.siteId, approvedAt: peopleSearchListings.approvedAt })
      .from(caseFactLinks)
      .leftJoin(peopleSearchListings, and(eq(peopleSearchListings.id, caseFactLinks.listingId), eq(peopleSearchListings.userId, caseFactLinks.userId)))
      .where(eq(caseFactLinks.userId, userId))
      .orderBy(asc(caseFactLinks.at))
    return rows.map((r) => {
      const mine = links.filter((x) => x.l.factId === r.id)
      const shown = mine.filter((x) => x.l.relation === 'shown')
      return toFact(r, shown.map(({ l, siteId, approvedAt }) => ({ listingId: l.listingId, siteId, approved: approvedAt !== null, attemptId: l.attemptId, pageHash: l.pageHash, quote: l.quote ? cipher.decrypt(l.quote) : null, at: l.at })), mine.filter((x) => x.l.relation === 'used').map((x) => x.l.listingId))
    })
  }

  /** The row must exist and be this person's: a result cannot point at nothing. */
  async function checkEvidence(tx: Tx, userId: string, e: CaseEvidence): Promise<void> {
    const table = { attempt: peopleSearchAttempts, opt_out: peopleSearchOptOuts, form_run: formRuns, message: messages, task: tasks }[e.kind]
    const [row] = await tx.select({ id: table.id }).from(table).where(and(eq(table.userId, userId), eq(table.id, e.id)))
    if (!row) throw new Error(`the evidence (${e.kind}) does not exist`)
  }

  /**
   * What the work really is, as a keyed hash, and whether its ids are in this case. Over the values: a fact or listing
   * that was deleted and found again has a new id and is still the same work.
   */
  async function identify(tx: Tx, userId: string, d: NewIntent['direction'], q?: WebQuery): Promise<string | null> {
    if (d.kind === 'web_search') {
      if (!q || d.siteId !== WEB || d.nameId !== q.name) return null
      const ids = [...new Set([q.name, ...q.all, ...q.any])]
      const rows = await tx.select({ id: caseFacts.id, kind: caseFacts.kind, key: caseFacts.valueKey }).from(caseFacts).where(and(eq(caseFacts.userId, userId), inArray(caseFacts.id, ids), ne(caseFacts.standing, 'rejected')))
      const byId = new Map(rows.map((r) => [r.id, r]))
      if (rows.length < ids.length || byId.get(q.name)?.kind !== 'name') return null
      const list = (xs: readonly string[]) => [...new Set(xs)].sort().join(',')
      return cipher.digest(`intent|${userId}|web|${[byId.get(q.name)!.key, q.spelling, list(q.all.map((x) => byId.get(x)!.key)), list(q.any.map((x) => byId.get(x)!.key)), list(q.sites), list(q.notSites), list(q.words)].join('|')}`)
    }
    const parts: string[] = [d.kind, d.siteId]
    for (const [id, kind] of [[d.nameId, 'name'], [d.cityId, 'city']] as const) {
      if (!id) {
        parts.push('-')
        continue
      }
      const [f] = await tx.select({ key: caseFacts.valueKey }).from(caseFacts).where(and(eq(caseFacts.userId, userId), eq(caseFacts.id, id), eq(caseFacts.kind, kind), ne(caseFacts.standing, 'rejected')))
      if (!f) return null
      parts.push(f.key)
    }
    if (d.listingId) {
      const [l] = await tx.select({ key: peopleSearchListings.listingKey, siteId: peopleSearchListings.siteId }).from(peopleSearchListings).where(and(eq(peopleSearchListings.userId, userId), eq(peopleSearchListings.id, d.listingId), ne(peopleSearchListings.status, 'rejected')))
      if (!l || l.siteId !== d.siteId) return null
      // The last part of a listing's key is the round: a second look is other work than the first.
      parts.push(l.key, d.key.split('|').at(-1)!)
    } else if (d.kind !== 'search_site' && d.kind !== 'hand_over_search') return null
    else if (d.kind === 'search_site' && !d.nameId) return null
    return cipher.digest(`intent|${userId}|${parts.join('|')}`)
  }

  const hasParent = async (tx: Tx, userId: string, id: string | null | undefined) =>
    !id || (await tx.select({ id: caseIntents.id }).from(caseIntents).where(and(eq(caseIntents.userId, userId), eq(caseIntents.id, id)))).length > 0

  /** Stores one job, or finds the one that is there. */
  async function add(tx: Tx, userId: string, i: NewIntent, status: 'queued' | 'dropped', shadow: boolean): Promise<AddedIntent> {
    const d = i.direction
    const repeatKey = await identify(tx, userId, d, i.query)
    if (!repeatKey || !(await hasParent(tx, userId, i.parentId))) return { key: d.key, result: 'unknown', id: null }
    const same = and(eq(caseIntents.userId, userId), eq(caseIntents.shadow, shadow), eq(caseIntents.repeatKey, repeatKey), inArray(caseIntents.status, THERE))
    const [there] = await tx.select({ id: caseIntents.id, status: caseIntents.status }).from(caseIntents).where(same)
    const t = now()
    if (there) {
      if (status === 'dropped' && there.status === 'queued') await tx.update(caseIntents).set({ status: 'dropped', outcome: 'not_worth_it', why: encText(i.why), updatedAt: t, finishedAt: t }).where(eq(caseIntents.id, there.id))
      else await tx.update(caseIntents).set({ repeats: sql`${caseIntents.repeats} + 1`, updatedAt: t }).where(eq(caseIntents.id, there.id))
      return { key: d.key, result: 'repeat', id: there.id }
    }
    const id = newId('int')
    await tx.insert(caseIntents).values({
      id,
      userId,
      shadow,
      parentId: i.parentId ?? null,
      kind: d.kind,
      siteId: d.siteId,
      listingId: d.listingId,
      nameId: d.nameId,
      cityId: d.cityId,
      directionKey: d.key,
      query: i.query ?? null,
      repeatKey,
      chosenBy: i.chosenBy,
      reason: word(d.reason),
      why: encText(i.why),
      status,
      ...(status === 'dropped' ? { outcome: 'not_worth_it', finishedAt: t } : {}),
      rank: Math.round(d.rank),
      needsModel: d.needsModel,
      visitsSite: VISITS.has(d.kind),
      acts: ACTS.has(d.kind),
      maxAttempts: Math.max(1, i.limits?.attempts ?? INTENT_LIMITS.attempts),
      maxMicroUsd: i.limits?.usd === undefined ? null : toMicro(i.limits.usd),
      maxSeconds: i.limits?.seconds ?? INTENT_LIMITS.seconds,
      deadlineAt: i.limits?.deadlineAt ?? null,
      runAfter: i.runAfter ?? t,
      createdAt: t,
      updatedAt: t,
    })
    return { key: d.key, result: 'added', id }
  }

  /** The jobs under a goal or job, itself not among them. */
  const under = (id: string) => sql`${caseIntents.id} in (with recursive tree as (select id from case_intents where parent_id = ${id} union select k.id from case_intents k join tree on k.parent_id = tree.id) select id from tree)`

  return {
    async syncGivenFacts(userId, list) {
      return change(userId, async (tx) => {
        const t = now()
        const have: Omit<typeof caseFacts.$inferSelect, 'seq'>[] = await tx.select().from(caseFacts).where(eq(caseFacts.userId, userId))
        const kept = new Set<string>()
        const judge = new Set<string>()
        let stronger = false
        for (const f of list) {
          const normal = normalizeFact(f)
          if (!normal) continue
          const key = valueKey(userId, f.kind, normal)
          const value = cipher.encrypt(JSON.stringify({ text: f.text.trim(), ...(f.region ? { region: f.region.trim() } : {}) }))
          const old = have.find((r) => r.kind === f.kind && r.valueKey === key)
          const role = f.role ?? null
          // The first mention wins: a legal name that is also listed as another name stays the legal name.
          if (old && kept.has(old.id)) continue
          if (old) {
            kept.add(old.id)
            if (old.standing === 'given' && old.role === role) continue
            await tx.update(caseFacts).set({ standing: 'given', role, value, updatedAt: t }).where(eq(caseFacts.id, old.id))
            stronger = true
            continue
          }
          const row = { id: newId('fct'), userId, kind: f.kind, role, standing: 'given' as const, valueKey: key, value, createdAt: t, updatedAt: t }
          await tx.insert(caseFacts).values(row)
          have.push(row)
          kept.add(row.id)
          stronger = true
        }
        const withdrawn = have.filter((r) => r.standing === 'given' && !kept.has(r.id)).map((r) => r.id)
        if (withdrawn.length) {
          const shown = new Set((await tx.selectDistinct({ id: caseFactLinks.factId }).from(caseFactLinks).where(and(inArray(caseFactLinks.factId, withdrawn), eq(caseFactLinks.relation, 'shown')))).map((r) => r.id))
          for (const id of await markUsers(tx, userId, withdrawn, t)) judge.add(id)
          const back = withdrawn.filter((id) => shown.has(id))
          if (back.length) {
            await tx.update(caseFacts).set({ standing: 'lead', role: sql`case ${caseFacts.role} when 'legal' then 'other' when 'current' then 'past' else ${caseFacts.role} end`, updatedAt: t }).where(inArray(caseFacts.id, back))
            await stopFactJobs(tx, userId, back, t)
          }
          await deleteFacts(tx, userId, withdrawn.filter((id) => !shown.has(id)), t)
        }
        if (stronger) for (const id of await markListings(tx, userId, unanswered, t)) judge.add(id)
        return { facts: await readFacts(tx, userId), judgeAgain: [...judge] }
      })
    },

    async addListingFacts(userId, listingId, list, from = {}) {
      return change(userId, async (tx) => {
        // Locked, so "not me" waits for us and then forgets what we add, or we see it.
        const [listing] = await tx.select({ status: peopleSearchListings.status }).from(peopleSearchListings).where(and(eq(peopleSearchListings.userId, userId), eq(peopleSearchListings.id, listingId))).for('share')
        if (!listing || listing.status === 'rejected') return []
        const t = now()
        const out = new Map<string, { id: string; standing: CaseFactStanding; created: boolean }>()
        for (const f of list) {
          const normal = normalizeFact(f)
          if (!normal) continue
          const key = valueKey(userId, f.kind, normal)
          const [old] = await tx.select({ id: caseFacts.id, standing: caseFacts.standing }).from(caseFacts).where(and(eq(caseFacts.userId, userId), eq(caseFacts.kind, f.kind), eq(caseFacts.valueKey, key)))
          const id = old?.id ?? newId('fct')
          // The person's own legal name and home come from them, never from a page.
          const role = f.kind === 'name' ? 'other' : f.kind === 'city' ? 'past' : null
          if (!old) await tx.insert(caseFacts).values({ id, userId, kind: f.kind, role, standing: 'lead', valueKey: key, value: cipher.encrypt(JSON.stringify({ text: f.text.trim(), ...(f.region ? { region: f.region.trim() } : {}) })), createdAt: t, updatedAt: t })
          if (!out.has(id)) out.set(id, { id, standing: old?.standing ?? 'lead', created: !old })
          if (old?.standing === 'rejected') continue
          const link = { attemptId: from.attemptId ?? null, pageHash: from.pageHash ?? null, quote: encText(f.quote), at: t }
          await tx.insert(caseFactLinks).values({ factId: id, listingId, relation: 'shown', userId, ...link }).onConflictDoUpdate({ target: [caseFactLinks.factId, caseFactLinks.listingId, caseFactLinks.relation], set: link })
        }
        return [...out.values()]
      })
    },

    listFacts: (userId) => readFacts(db, userId),

    async factOutlines(userId) {
      const [rows, links] = await Promise.all([
        db.select({ id: caseFacts.id, kind: caseFacts.kind, role: caseFacts.role, standing: caseFacts.standing }).from(caseFacts).where(eq(caseFacts.userId, userId)).orderBy(asc(caseFacts.seq)),
        db.selectDistinct({ factId: caseFactLinks.factId, siteId: peopleSearchListings.siteId }).from(caseFactLinks).innerJoin(peopleSearchListings, eq(peopleSearchListings.id, caseFactLinks.listingId)).where(and(eq(caseFactLinks.userId, userId), eq(caseFactLinks.relation, 'shown'))),
      ])
      return rows.map((r) => ({ ...r, siteIds: links.filter((l) => l.factId === r.id).map((l) => l.siteId) }))
    },

    async setFactStanding(userId, factId, standing) {
      return change(userId, async (tx) => {
        const [f] = await tx.select().from(caseFacts).where(and(eq(caseFacts.userId, userId), eq(caseFacts.id, factId)))
        if (!f || f.standing === standing || f.standing === 'rejected') return false
        if (f.standing === 'given' && standing !== 'rejected') return false
        const t = now()
        await markUsers(tx, userId, [factId], t)
        if (standing === 'rejected') {
          await stopFactJobs(tx, userId, [factId], t)
          await tx.delete(caseFactLinks).where(eq(caseFactLinks.factId, factId))
        } else if (standing !== 'lead') await markListings(tx, userId, unanswered, t)
        await tx.update(caseFacts).set({ standing, updatedAt: t, ...(standing === 'rejected' ? { value: null } : {}) }).where(eq(caseFacts.id, factId))
        return true
      })
    },

    async saveVerdict(userId, listingId, v) {
      return change(userId, async (tx) => {
        const mine = and(eq(peopleSearchListings.userId, userId), eq(peopleSearchListings.id, listingId))
        const [l] = await tx.select().from(peopleSearchListings).where(mine).for('update')
        if (!l || l.status === 'rejected') return false
        const t = now()
        if (v.verdict !== 'no' && l.status === 'found' && l.approvedAt === null) {
          const details: ListingDetails = { ...decJson<ListingDetails>(l.details), reasons: v.reasons, score: v.score, facts: v.facts, missing: v.missing }
          delete details.ruledOut
          await tx.update(peopleSearchListings).set({ verdict: v.verdict, details: encJson(details)!, updatedAt: t }).where(mine)
        }
        const ids = [...new Set(v.uses.map((u) => u.factId))]
        const good = ids.length ? new Set((await tx.select({ id: caseFacts.id }).from(caseFacts).where(and(eq(caseFacts.userId, userId), inArray(caseFacts.id, ids), ne(caseFacts.standing, 'rejected')))).map((r) => r.id)) : new Set<string>()
        await tx.delete(caseFactLinks).where(and(eq(caseFactLinks.userId, userId), eq(caseFactLinks.listingId, listingId), eq(caseFactLinks.relation, 'used')))
        const uses = [...new Map(v.uses.filter((u) => good.has(u.factId)).map((u) => [u.factId, u])).values()]
        if (uses.length) await tx.insert(caseFactLinks).values(uses.map((u) => ({ factId: u.factId, listingId, relation: 'used' as const, userId, effect: u.effect, at: t })))
        // A fact that went while it was being judged: the verdict stands on nothing, so it is judged once more.
        if (good.size < ids.length) await tx.update(peopleSearchListings).set({ judgeAgainAt: t }).where(mine)
        else await tx.update(peopleSearchListings).set({ judgeAgainAt: null }).where(and(mine, lt(peopleSearchListings.judgeAgainAt, v.readAt)))
        return true
      })
    },

    async listingsToJudge(userId) {
      const rows = await db.select({ id: peopleSearchListings.id }).from(peopleSearchListings).where(and(eq(peopleSearchListings.userId, userId), isNotNull(peopleSearchListings.judgeAgainAt), ne(peopleSearchListings.status, 'rejected'))).orderBy(asc(peopleSearchListings.judgeAgainAt), asc(peopleSearchListings.id))
      return rows.map((r) => r.id)
    },

    async openGoal(userId, g) {
      return change(userId, async (tx) => {
        let about = '-'
        let siteId: string | null = null
        if (g.listingId) {
          const [l] = await tx.select({ key: peopleSearchListings.listingKey, siteId: peopleSearchListings.siteId }).from(peopleSearchListings).where(and(eq(peopleSearchListings.userId, userId), eq(peopleSearchListings.id, g.listingId)))
          if (!l) throw new Error('a goal about a listing this case does not have')
          about = l.key
          siteId = l.siteId
        }
        const repeatKey = cipher.digest(`goal|${userId}|${g.kind}|${about}`)
        const [there] = await tx.select({ id: caseIntents.id, status: caseIntents.status }).from(caseIntents).where(and(eq(caseIntents.userId, userId), eq(caseIntents.shadow, false), eq(caseIntents.repeatKey, repeatKey), inArray(caseIntents.status, THERE)))
        const t = now()
        if (there) {
          if (there.status === 'dropped') await tx.update(caseIntents).set({ status: 'open', outcome: null, finishedAt: null, updatedAt: t }).where(eq(caseIntents.id, there.id))
          return there.id
        }
        const id = newId('int')
        await tx.insert(caseIntents).values({ id, userId, kind: g.kind, isGoal: true, siteId, listingId: g.listingId ?? null, repeatKey, chosenBy: g.chosenBy ?? 'code', reason: word(g.reason ?? 'case_opened'), why: encText(g.why), status: 'open', maxAttempts: 1, maxSeconds: 0, runAfter: t, createdAt: t, updatedAt: t })
        return id
      })
    },

    async planGoal(userId, id, plan) {
      await change(userId, (tx) => tx.update(caseIntents).set({ detail: encJson(plan), updatedAt: now() }).where(and(eq(caseIntents.userId, userId), eq(caseIntents.id, id), eq(caseIntents.isGoal, true), eq(caseIntents.status, 'open'))))
    },

    async closeGoal(userId, id, r) {
      return change(userId, async (tx) => {
        const [g] = await tx.select({ id: caseIntents.id }).from(caseIntents).where(and(eq(caseIntents.userId, userId), eq(caseIntents.id, id), eq(caseIntents.isGoal, true), eq(caseIntents.status, 'open')))
        if (!g) return false
        const t = now()
        if (r.status === 'done') await checkEvidence(tx, userId, r.evidence)
        await tx
          .update(caseIntents)
          .set({ status: r.status, outcome: word(r.outcome), detail: null, updatedAt: t, finishedAt: t, ...(r.status === 'done' ? { evidenceKind: r.evidence.kind, evidenceId: r.evidence.id } : r.why ? { why: encText(r.why) } : {}) })
          .where(eq(caseIntents.id, id))
        await stopWhere(tx, and(eq(caseIntents.userId, userId), under(id)), 'goal_closed', t)
        return true
      })
    },

    async addIntents(userId, list, { maxLive = Infinity, shadow = false } = {}) {
      return change(userId, async (tx) => {
        const [row] = await tx.select({ n: sql<number>`count(*)::int` }).from(caseIntents).where(and(eq(caseIntents.userId, userId), eq(caseIntents.shadow, shadow), eq(caseIntents.isGoal, false), inArray(caseIntents.status, LIVE)))
        let room = maxLive - (row?.n ?? 0)
        const out: AddedIntent[] = []
        for (const i of list) {
          if (room <= 0) {
            out.push({ key: i.direction.key, result: 'full', id: null })
            continue
          }
          const a = await add(tx, userId, i, 'queued', shadow)
          if (a.result === 'added') room--
          out.push(a)
        }
        return out
      })
    },

    async refuseIntent(userId, r) {
      return change(userId, async (tx) => {
        const t = now()
        const shadow = r.shadow ?? false
        const outcome = word(r.outcome)
        // The key came from a model and may name nothing that exists, or hold a name: only its hash is readable.
        const repeatKey = cipher.digest(`refused|${userId}|${outcome}|${r.key}`)
        const [before] = await tx.update(caseIntents).set({ repeats: sql`${caseIntents.repeats} + 1`, updatedAt: t }).where(and(eq(caseIntents.userId, userId), eq(caseIntents.shadow, shadow), eq(caseIntents.status, 'refused'), eq(caseIntents.repeatKey, repeatKey))).returning({ id: caseIntents.id, repeats: caseIntents.repeats })
        if (before) return before
        const id = newId('int')
        await tx.insert(caseIntents).values({
          id, userId, shadow,
          parentId: (await hasParent(tx, userId, r.parentId)) ? (r.parentId ?? null) : null,
          kind: r.kind ?? null,
          siteId: r.siteId && /^[a-z0-9-]{1,80}$/.test(r.siteId) ? r.siteId : null,
          repeatKey,
          chosenBy: r.chosenBy,
          reason: 'asked_for',
          why: encText(r.why),
          detail: encJson({ asked: r.key.slice(0, 500) }),
          status: 'refused',
          outcome,
          maxAttempts: 0,
          maxSeconds: 0,
          runAfter: t,
          createdAt: t,
          updatedAt: t,
          finishedAt: t,
        })
        return { id, repeats: 0 }
      })
    },

    dropDirection: (userId, i) => change(userId, (tx) => add(tx, userId, i, 'dropped', false)),

    async reviveDirection(userId, id) {
      return change(userId, async (tx) => (await tx.update(caseIntents).set({ status: 'stopped', updatedAt: now() }).where(and(eq(caseIntents.userId, userId), eq(caseIntents.id, id), eq(caseIntents.status, 'dropped'), eq(caseIntents.isGoal, false))).returning({ id: caseIntents.id })).length > 0)
    },

    async settleShadow(userId, id, r) {
      const t = now()
      return change(userId, async (tx) => (await tx.update(caseIntents).set({ status: r.good ? 'done' : 'failed', outcome: word(r.outcome), updatedAt: t, finishedAt: t }).where(and(eq(caseIntents.userId, userId), eq(caseIntents.id, id), eq(caseIntents.shadow, true), eq(caseIntents.status, 'queued'))).returning({ id: caseIntents.id })).length > 0)
    },

    async intentOutlines(userId, { limit = 200, statuses, shadow = false } = {}) {
      const rows = await db.select().from(caseIntents).where(and(eq(caseIntents.userId, userId), eq(caseIntents.shadow, shadow), statuses ? inArray(caseIntents.status, [...statuses]) : undefined)).orderBy(desc(caseIntents.createdAt), desc(caseIntents.id)).limit(limit)
      return rows.map(toIntent)
    },
    async listIntents(userId, { since } = {}) {
      const rows = await db.select().from(caseIntents).where(and(eq(caseIntents.userId, userId), since === undefined ? undefined : or(inArray(caseIntents.status, ['queued', 'running']), gte(caseIntents.updatedAt, since)))).orderBy(asc(caseIntents.createdAt), asc(caseIntents.id))
      return rows.map((r) => ({ ...toIntent(r), why: r.why ? cipher.decrypt(r.why) : null, detail: r.detail ? decJson<unknown>(r.detail) : null }))
    },

    async claimIntent(o) {
      return db.transaction(async (tx) => {
        // One claim at a time: "is another job on this site?" and taking this one must not be two steps.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('case-claim', 0))`)
        const t = now()
        const [next] = await tx.execute<{ id: string }>(sql`
          select i.id from case_intents i
          join customers c on c.user_id = i.user_id
          cross join lateral (select count(*)::int as n from case_intents r where r.user_id = i.user_id and r.status = 'running') busy
          where i.status = 'queued' and not i.shadow and not i.is_goal
            and i.run_after <= ${t} and (i.deadline_at is null or i.deadline_at > ${t})
            and ${allowed}
            and (not i.visits_site or not exists (select 1 from case_intents v where v.site_id = i.site_id and v.visits_site and v.status = 'running'))
            and busy.n < ${o.perPerson ?? 1_000_000}
            ${o.id ? sql`and i.id = ${o.id}` : sql``}
            ${o.userId ? sql`and i.user_id = ${o.userId}` : sql``}
            ${o.kinds ? sql`and i.kind in (${sql.join([...o.kinds, ''].map((k) => sql`${k}`), sql`, `)})` : sql``}
            ${o.allowModel === false ? sql`and not i.needs_model` : sql``}
          -- Removal before searching, then whoever has the least running, then the case's own order.
          order by i.acts desc, busy.n, i.rank desc, i.created_at, i.id
          limit 1 for update of i skip locked`)
        if (!next) return null
        const token = randomUUID()
        const [row] = await tx
          .update(caseIntents)
          .set({ status: 'running', claimToken: token, worker: o.worker, claimedAt: t, leaseUntil: t + o.leaseMs, attempts: sql`${caseIntents.attempts} + 1`, stopWhy: null, updatedAt: t })
          .where(eq(caseIntents.id, next.id))
          .returning()
        const r = row!
        return { ...toIntent(r), kind: r.kind as CaseJobKind, userId: r.userId, token, leaseUntil: r.leaseUntil!, leftUsd: r.maxMicroUsd === null ? null : Math.max(0, r.maxMicroUsd - r.costMicros) / 1_000_000 }
      })
    },

    async renewIntent(id, token, leaseMs) {
      const t = now()
      // A lease that ran out is not renewed: another worker may be about to take the job.
      const [row] = await db.execute<{ stop_why: string | null; ok: boolean }>(sql`
        update case_intents i set lease_until = ${t + leaseMs}, updated_at = ${t} from customers c
        where i.id = ${id} and i.claim_token = ${token} and i.status = 'running' and i.lease_until > ${t} and c.user_id = i.user_id
        returning i.stop_why, (${allowed}) as ok`)
      if (!row) return { state: 'lost' }
      if (row.stop_why) return { state: 'stop', why: row.stop_why }
      return row.ok ? { state: 'ok' } : { state: 'stop', why: 'no_consent' }
    },

    async beginSubmission(id, token) {
      return db.transaction(async (tx) => {
        const [who] = await tx.select({ userId: caseIntents.userId }).from(caseIntents).where(and(eq(caseIntents.id, id), eq(caseIntents.claimToken, token)))
        if (!who) return { ok: false, why: 'lost' }
        // The customer's row first, and locked: a withdrawal either came before us and is seen, or waits until the key is out.
        await tx.execute(sql`select 1 from customers where user_id = ${who.userId} for share`)
        const t = now()
        const [i] = await tx.select().from(caseIntents).where(and(eq(caseIntents.id, id), eq(caseIntents.claimToken, token))).for('update')
        if (!i || i.status !== 'running' || i.leaseUntil === null || i.leaseUntil <= t) return { ok: false, why: 'lost' }
        if (!i.acts || !i.kind || !i.siteId) return { ok: false, why: 'sends_nothing' }
        if (i.stopWhy) return { ok: false, why: i.stopWhy === 'consent_withdrawn' ? 'no_consent' : 'stopped' }
        const [may] = await tx.execute<{ ok: boolean }>(sql`select (${allowed}) as ok from case_intents i join customers c on c.user_id = i.user_id where i.id = ${id}`)
        if (!may?.ok) return { ok: false, why: 'no_consent' }
        const [mine] = await tx.select().from(caseSubmissions).where(and(eq(caseSubmissions.intentId, id), eq(caseSubmissions.attempt, i.attempts)))
        if (mine) return mine.state === 'begun' ? { ok: true, key: mine.key } : { ok: false, why: 'unsettled' }

        let about = i.siteId
        if (i.listingId) {
          // Without the person's yes to it now, nothing goes out for it, whoever asks.
          const [l] = await tx.select({ key: peopleSearchListings.listingKey }).from(peopleSearchListings).where(and(eq(peopleSearchListings.userId, i.userId), eq(peopleSearchListings.id, i.listingId), ne(peopleSearchListings.status, 'rejected'), isNotNull(peopleSearchListings.approvedAt)))
          if (!l) return { ok: false, why: 'stopped' }
          about = l.key
        }
        // A letter goes to the company, whichever of its listings it is about.
        const targetKey = cipher.digest(`target|${i.userId}|${i.kind}|${i.kind === 'send_letter' ? i.siteId : about}`)
        const same = and(eq(caseSubmissions.userId, i.userId), eq(caseSubmissions.kind, i.kind), eq(caseSubmissions.targetKey, targetKey))
        // A site can send a second link the same day, and each link is its own.
        if (i.kind !== 'confirm_link') {
          const [sent] = await tx.select({ key: caseSubmissions.key }).from(caseSubmissions).where(and(same, eq(caseSubmissions.state, 'sent'), sql`${caseSubmissions.begunAt} > ${t - SUBMIT_GAP_MS}`)).limit(1)
          if (sent) return { ok: false, why: 'just_sent' }
        }
        const key = newId('sub')
        const made = await tx
          .insert(caseSubmissions)
          .values({ key, userId: i.userId, intentId: id, attempt: i.attempts, kind: i.kind, siteId: i.siteId, listingId: i.listingId, targetKey, state: 'begun', begunAt: t })
          .onConflictDoNothing()
          .returning({ key: caseSubmissions.key })
        return made.length ? { ok: true, key } : { ok: false, why: 'unsettled' }
      })
    },

    async reserveUsd(id, token, o) {
      return db.transaction(async (tx) => {
        const [who] = await tx.select({ userId: caseIntents.userId }).from(caseIntents).where(and(eq(caseIntents.id, id), eq(caseIntents.claimToken, token), eq(caseIntents.status, 'running')))
        if (!who) return 'none'
        await lockCase(tx, who.userId)
        const [paid] = await tx.select({ all: sql<string>`coalesce(sum(${spend.microUsd}), 0)`, dearest: sql<string>`coalesce(max(${spend.microUsd}) filter (where ${spend.kind} = 'scan'), 0)`, form: sql<string>`coalesce(max(${spend.microUsd}) filter (where ${spend.kind} = 'opt_out'), 0)` }).from(spend).where(spentUnder(who.userId, o.ref))
        // A form or link that runs has set nothing aside, because nothing holds it back. Its money is left free by the searches.
        const form = Math.max(toMicro(o.searchUsd), Number(paid?.form ?? 0))
        const [held] = await tx.select({ n: sql<string>`coalesce(sum(case when ${caseIntents.kind} in ('opt_out', 'confirm_link') then ${form}::bigint else ${caseIntents.reservedMicros} end), 0)` }).from(caseIntents).where(and(eq(caseIntents.userId, who.userId), eq(caseIntents.status, 'running'), ne(caseIntents.id, id)))
        const [need, limit, all, others] = [Math.max(toMicro(o.searchUsd), Number(paid?.dearest ?? 0)), toMicro(o.limitUsd), Number(paid?.all ?? 0), Number(held?.n ?? 0)]
        const ok = all < limit && all + others + need <= limit
        await tx.update(caseIntents).set({ reservedMicros: ok ? need : 0 }).where(eq(caseIntents.id, id))
        return ok ? 'ok' : all < limit && all + need <= limit ? 'busy' : 'none'
      })
    },

    async finishIntent(id, token, r) {
      return db.transaction(async (tx) => {
        const [i] = await tx.select().from(caseIntents).where(and(eq(caseIntents.id, id), eq(caseIntents.claimToken, token))).for('update')
        // `cut_off`: its lease ran out after it may have sent something. Nobody else took it, so its result is still worth having.
        if (!i || !(i.status === 'running' || (i.status === 'failed' && i.outcome === 'cut_off'))) return false
        const outcome = word(r.outcome)
        const t = now()
        if (r.evidence) await checkEvidence(tx, i.userId, r.evidence)
        const [sub] = await tx.select().from(caseSubmissions).where(and(eq(caseSubmissions.intentId, id), eq(caseSubmissions.attempt, i.attempts)))
        const evidence = r.evidence ? { evidenceKind: r.evidence.kind, evidenceId: r.evidence.id } : {}
        if (r.submission && !sub) throw new Error('a submission ended that was never begun')
        if (sub && (sub.state === 'begun' || (sub.state === 'unclear' && r.submission))) {
          const state = r.submission ?? 'unclear'
          await tx.update(caseSubmissions).set({ state, ...evidence, settledAt: state === 'unclear' ? null : t }).where(eq(caseSubmissions.key, sub.key))
        }
        if (r.status === 'done' && !r.evidence) throw new Error('a job is done only with evidence')
        const cost = i.costMicros + toMicro(r.costUsd ?? 0)
        // The listing turned out to be somebody else's while this ran: what was seen of it is not kept.
        const theirs = i.stopWhy === 'not_theirs' || i.stopWhy === 'listing_gone'
        const detail = theirs ? { detail: null, why: null } : r.detail === undefined ? {} : { detail: encJson(r.detail) }
        const ended = sub ? (r.submission ?? 'unclear') : null
        const maySend = ended !== null && ended !== 'not_sent'
        const again = r.status === 'retry' || r.status === 'put_back'
        // Something was begun, so our side was not merely busy: that is a try.
        const putBack = r.status === 'put_back' && !sub
        if (again && !maySend && i.status === 'running') {
          const left = putBack ? i.putBack < MAX_PUT_BACK : i.attempts < i.maxAttempts && (i.maxMicroUsd === null || cost < i.maxMicroUsd)
          if (left) {
            await tx
              .update(caseIntents)
              // Called off while it ran: it does not go back in line.
              .set({ status: i.stopWhy ? 'stopped' : 'queued', outcome: i.stopWhy ?? outcome, ...(i.stopWhy ? { finishedAt: t } : {}), runAfter: r.retryAt ?? t, claimToken: null, leaseUntil: null, costMicros: cost, updatedAt: t, ...detail, ...evidence, ...(putBack ? { attempts: i.attempts - 1, putBack: i.putBack + 1 } : {}) })
              .where(eq(caseIntents.id, id))
            return true
          }
        }
        await tx.update(caseIntents).set({ status: again || (r.status === 'done' && ended === 'unclear') ? 'failed' : (r.status as 'done' | 'failed' | 'refused'), outcome, claimToken: null, leaseUntil: null, costMicros: cost, updatedAt: t, finishedAt: t, ...detail, ...evidence }).where(eq(caseIntents.id, id))
        return true
      })
    },

    async recoverIntents() {
      return db.transaction(async (tx) => {
        const t = now()
        await tx.update(caseIntents).set({ status: 'stopped', outcome: 'too_late', updatedAt: t, finishedAt: t }).where(and(eq(caseIntents.status, 'queued'), eq(caseIntents.shadow, false), lt(caseIntents.deadlineAt, t)))
        const lost = await tx.select().from(caseIntents).where(and(eq(caseIntents.status, 'running'), lt(caseIntents.leaseUntil, t))).orderBy(asc(caseIntents.id)).for('update', { skipLocked: true })
        const out: RecoveredIntent[] = []
        for (const i of lost) {
          const [sub] = await tx.select().from(caseSubmissions).where(and(eq(caseSubmissions.intentId, i.id), eq(caseSubmissions.attempt, i.attempts), ne(caseSubmissions.state, 'not_sent')))
          const about = { id: i.id, userId: i.userId, kind: i.kind, siteId: i.siteId, listingId: i.listingId }
          if (sub) {
            // The key was out: the form may have gone. The token stays, so a worker that was only slow can still tell us.
            await tx.update(caseSubmissions).set({ state: 'unclear' }).where(and(eq(caseSubmissions.key, sub.key), eq(caseSubmissions.state, 'begun')))
            await tx.update(caseIntents).set({ status: 'failed', outcome: 'cut_off', leaseUntil: null, updatedAt: t, finishedAt: t }).where(eq(caseIntents.id, i.id))
            out.push({ ...about, result: 'failed', mayHaveSent: true })
            continue
          }
          const again = !i.stopWhy && i.attempts < i.maxAttempts
          await tx
            .update(caseIntents)
            .set({ claimToken: null, leaseUntil: null, updatedAt: t, ...(again ? { status: 'queued', outcome: 'holder_lost', runAfter: t } : { status: i.stopWhy ? 'stopped' : 'failed', outcome: i.stopWhy ?? 'holder_lost', finishedAt: t }) })
            .where(eq(caseIntents.id, i.id))
          out.push({ ...about, result: again ? 'queued' : 'failed', mayHaveSent: false })
        }
        return out
      })
    },

    async stopIntents(userId, o) {
      return db.transaction(async (tx) => {
        await lockCase(tx, userId)
        return stopWhere(tx, and(eq(caseIntents.userId, userId), o.acting ? eq(caseIntents.acts, true) : undefined, o.listingId ? eq(caseIntents.listingId, o.listingId) : undefined), o.why, now())
      })
    },

    async stopAllIntents(why, { workersGone = false } = {}) {
      return db.transaction(async (tx) => {
        const t = now()
        const r = await stopWhere(tx, eq(caseIntents.shadow, false), why, t)
        if (workersGone) await tx.update(caseIntents).set({ leaseUntil: t - 1 }).where(eq(caseIntents.status, 'running'))
        return r
      })
    },
    async removalsUnderWay() {
      const [l, t] = [peopleSearchListings, now()]
      const rows = await db.selectDistinct({ userId: l.userId }).from(l).where(and(isNotNull(l.approvedAt), or(
        and(inArray(l.status, ['confirmed', 'reappeared', 'failed']), or(isNull(l.retryAt), lt(l.retryAt, t))),
        // After the last planned look there is nothing more to do by itself.
        and(inArray(l.status, ['awaiting_email', 'submitted', 'opted_out', 'manual']), sql`coalesce(${l.submittedAt}, ${l.approvedAt}) > ${t - 60 * 86_400_000}`),
      )))
      return rows.map((r) => r.userId)
    },

    async unsettledSubmissions(userId) {
      return (await db.select().from(caseSubmissions).where(and(eq(caseSubmissions.userId, userId), inArray(caseSubmissions.state, ['begun', 'unclear']))).orderBy(asc(caseSubmissions.begunAt))).map(toSubmission)
    },
    async settleSubmission(userId, key, state, evidence) {
      return change(userId, async (tx) => {
        await checkEvidence(tx, userId, evidence)
        // One that is still open belongs to the job that began it.
        return (await tx.update(caseSubmissions).set({ state, settledAt: now(), evidenceKind: evidence.kind, evidenceId: evidence.id }).where(and(eq(caseSubmissions.userId, userId), eq(caseSubmissions.key, key), eq(caseSubmissions.state, 'unclear'))).returning({ key: caseSubmissions.key })).length > 0
      })
    },
    async listSubmissions(userId) {
      return (await db.select().from(caseSubmissions).where(eq(caseSubmissions.userId, userId)).orderBy(asc(caseSubmissions.begunAt))).map(toSubmission)
    },

    async forgetDetails(userId, since) {
      return (await db.update(caseIntents).set({ detail: null }).where(and(eq(caseIntents.userId, userId), isNotNull(caseIntents.detail), inArray(caseIntents.kind, ['search_site', 'web_search', 'open_listing']), sql`${caseIntents.createdAt} >= ${since}`)).returning({ k: caseIntents.id })).length
    },
    async reviveDropped(userId, before) {
      return change(userId, async (tx) => (await tx.update(caseIntents).set({ status: 'stopped', updatedAt: now() }).where(and(eq(caseIntents.userId, userId), eq(caseIntents.status, 'dropped'), eq(caseIntents.isGoal, false), lt(caseIntents.finishedAt, before))).returning({ id: caseIntents.id })).length)
    },

    async forgetCaseTexts(before) {
      const quotes = await db.update(caseFactLinks).set({ quote: null }).where(and(isNotNull(caseFactLinks.quote), lt(caseFactLinks.at, before))).returning({ k: caseFactLinks.factId })
      const texts = await db.update(caseIntents).set({ why: null, detail: null }).where(and(or(isNotNull(caseIntents.why), isNotNull(caseIntents.detail)), lt(caseIntents.finishedAt, before))).returning({ id: caseIntents.id })
      const shadow = await db.delete(caseIntents).where(and(eq(caseIntents.shadow, true), lt(caseIntents.createdAt, before))).returning({ id: caseIntents.id })
      // A listing was deleted or answered "not me" and the process died before the case forgot it.
      const left = await db
        .selectDistinct({ userId: caseFactLinks.userId, listingId: caseFactLinks.listingId })
        .from(caseFactLinks)
        .leftJoin(peopleSearchListings, eq(peopleSearchListings.id, caseFactLinks.listingId))
        .where(or(isNull(peopleSearchListings.id), eq(peopleSearchListings.status, 'rejected')))
      const byUser = new Map<string, string[]>()
      for (const l of left) byUser.set(l.userId, [...(byUser.get(l.userId) ?? []), l.listingId])
      let facts = 0
      for (const [userId, ids] of byUser) facts += await forgetListingsInCase(db, userId, ids, 'listing_gone', now())
      return { texts: quotes.length + texts.length, shadow: shadow.length, facts }
    },

    async caseHealth(since) {
      const i = caseIntents
      const handed = (kind: 'removal' | 'search', join: SQL) =>
        db.execute<{ n: number; oldest: string | null }>(sql`select count(*)::int as n, min(t.created_at) as oldest from tasks t where t.status = 'open' and ${join}`).then(([r]) => ({ kind, waiting: r?.n ?? 0, oldestAt: r?.oldest == null ? null : Number(r.oldest) }))
      const handOvers = await Promise.all([
        handed('removal', sql`(exists (select 1 from people_search_listings l where l.user_id = t.user_id and l.task_id = t.id and l.status = 'manual') or exists (select 1 from case_intents h where h.user_id = t.user_id and h.kind = 'hand_over_look' and h.evidence_kind = 'task' and h.evidence_id = t.id))`),
        handed('search', sql`exists (select 1 from case_intents h where h.user_id = t.user_id and h.kind = 'hand_over_search' and h.evidence_kind = 'task' and h.evidence_id = t.id)`),
      ])
      const [cost] = await db.execute<{ cases: number; usd: string | null; lead: string | null }>(sql`
        with who as (select distinct user_id from case_intents where not shadow and updated_at >= ${since})
        select (select count(*)::int from who) as cases, sum(s.micro_usd) as usd, sum(s.micro_usd) filter (where s.kind = 'lead') as lead
        from spend s join who on who.user_id = s.user_id where s.at >= ${since} and s.kind in ('lead', 'scan', 'research', 'opt_out')`)
      const [jobs, [open]] = await Promise.all([
        db
          .select({ siteId: i.siteId, kind: i.kind, status: i.status, outcome: i.outcome, shadow: i.shadow, n: sql<number>`(count(*) + sum(case when ${i.status} = 'refused' then ${i.repeats} else 0 end))::int`, usd: sql<number>`sum(${i.costMicros}) / 1000000.0`.mapWith(Number) })
          .from(i)
          .where(and(eq(i.isGoal, false), sql`${i.updatedAt} >= ${since}`))
          .groupBy(i.siteId, i.kind, i.status, i.outcome, i.shadow)
          .orderBy(i.siteId, i.kind, i.status, i.outcome),
        db.select({ n: sql<number>`count(*)::int`, oldest: sql<string | null>`min(${caseSubmissions.begunAt})` }).from(caseSubmissions).where(inArray(caseSubmissions.state, ['begun', 'unclear'])),
      ])
      return { jobs, unsettled: open?.n ?? 0, oldestUnsettledAt: open?.oldest == null ? null : Number(open.oldest), handOvers, cost: { cases: cost?.cases ?? 0, usd: Number(cost?.usd ?? 0) / 1_000_000, leadUsd: Number(cost?.lead ?? 0) / 1_000_000 } }
    },

    async deleteCase(tx, userId) {
      // The jobs first, as whoever finishes one locks them, and their submissions go with them.
      const submissions = await tx.select({ k: caseSubmissions.key }).from(caseSubmissions).where(eq(caseSubmissions.userId, userId))
      return {
        caseSubmissions: submissions.length,
        caseIntents: (await tx.delete(caseIntents).where(eq(caseIntents.userId, userId)).returning({ k: caseIntents.id })).length,
        caseFactLinks: (await tx.delete(caseFactLinks).where(eq(caseFactLinks.userId, userId)).returning({ k: caseFactLinks.factId })).length,
        caseFacts: (await tx.delete(caseFacts).where(eq(caseFacts.userId, userId)).returning({ k: caseFacts.id })).length,
      }
    },
  }
}
