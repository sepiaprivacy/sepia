// People-search rows: scans, per-site results, listings (kept across scans), opt-out evidence, hints and the operator's
// mode override. Rows only, no policy: matching is @sepia/core, the flow is apps/api/src/people-search.ts and the
// agent's tools. Every query filters by the profile id. PII is encrypted; listing URLs are found by an HMAC.

import { createHash, randomUUID } from 'node:crypto'
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, notInArray, or, sql } from 'drizzle-orm'
import { type FillProof, type FillResult, type ListingNeeds, type ListingStatus, LOOK_ANSWERS, type MatchVerdict, type PageLine, type PeopleSearchMode, RECIPE_MODEL, type RoundState, type ScanTrigger, type SearchHintsInput, type SearchProof, type SearchWhy } from '@sepia/contracts'
import { nameParts, type MissingFact, type UsedFact } from '@sepia/core'
import { forgetListingsInCase, stopForListing, stopWebSearches, type StopWhy } from './cases.ts'
import type { Db } from './client.ts'
import type { Cipher } from './crypto.ts'
import { brokerStats, dependentAttestations, peopleSearchAttempts, peopleSearchListings, peopleSearchNames, peopleSearchOptOuts, peopleSearchProfiles, peopleSearchResults, peopleSearchScans, peopleSearchSightings, tasks, unknownSites } from './schema.ts'

/** The site was asked to remove the listing, and nothing has settled it yet. */
const ASKED: readonly ListingStatus[] = ['submitted', 'awaiting_email', 'opted_out']

/** Extra fields a status change may carry. */
export interface ListingStatusExtra {
  attempts?: number
  retryAt?: number | null
  needs?: ListingNeeds | null
  submittedAt?: number | null
  confirmMailAt?: number | null
  recordKnown?: boolean
  pickChecked?: boolean
  returnedAt?: number | null
  /** With `removed` only: settled without its page having been read (the site is off). It carries no `removedAt`. */
  unproven?: true
}

export interface ScanRecord {
  id: string
  trigger: ScanTrigger
  mode: PeopleSearchMode
  status: 'queued' | 'running' | 'done' | 'failed'
  sitesTotal: number
  sitesSearched: number
  /** Model spend of the scan, in dollars. */
  costUsd: number
  startedAt: number
  finishedAt: number | null
  /** Set while (and after) the investigator worked on it. */
  round: RoundState | null
}

/** One search run on a site in a scan: what was looked for, and how it went. */
export interface SiteQuery {
  label: string
  outcome: string
}

export interface SiteResultRecord {
  id: string
  scanId: string
  siteId: string
  outcome: string
  candidates: number
  notes: string
  finalUrl: string | null
  /** Set when our side failed, not the site. */
  reason: string | null
  /** Of the search that decided (contracts `SearchWhy`). */
  why: string | null
  /** The searches run on this site (the legal name, then other names and past cities). */
  queries: SiteQuery[]
  screenshotKey: string | null
  at: number
}

/**
 * What one search did and saw. The fields are the browser service's own (`SearchProof`); from a service that sends
 * none, or that could not be reached, only what the API knows by itself is filled in and the rest is null.
 */
export interface AttemptProof extends Omit<SearchProof, 'browser'> {
  browser: string | null
}

export interface NewAttempt {
  scanId: string
  siteId: string
  /**
   * Not a search but a look at this listing's own page. After an opt-out the outcome is `gone`, `listed` or `unreadable`. `read`:
   * the page was opened to compare it with the person, and a page that could not be read keeps the browser's own word. `shown`: a
   * search engine showed it (the site's own page was not read).
   */
  listingId?: string
  /** What the page printed, for whoever checks the finding, and the sha256 of it. The text goes with what the page said (retention). */
  page?: { lines: PageLine[]; textHash: string | null }
  /** What was looked for, in words: "Mary Jones in Columbus, OH". */
  label: string
  outcome: string
  /** Set when our side failed, not the site. */
  reason?: string
  notes: string
  why?: SearchWhy
  screenshot: string | null
  proof: AttemptProof
  /** The listings the search ended with: when the browser ended on one's own page, that address goes with what the page said. */
  listed?: readonly string[]
}

export interface AttemptRecord extends AttemptProof, Pick<NewAttempt, 'scanId' | 'siteId' | 'label' | 'outcome' | 'notes' | 'why'> {
  id: string
  listingId: string | null
  reason: string | null
  screenshotKey: string | null
  /** Of the PNG as it was taken. It stays when the screenshot is deleted, so a copy the person saved can still be checked. */
  screenshotSha256: string | null
  /** The page as it was read, when it was kept. */
  pageLines?: PageLine[]
  pageHash?: string | null
  at: number
}

/** The encrypted JSON of an attempt. What the page printed has its own column: it can go sooner than the rest. */
type AttemptDetails = Omit<AttemptProof, 'answer' | 'pageTitle'> & Pick<AttemptRecord, 'label' | 'notes' | 'why' | 'screenshotSha256' | 'pageHash'>
/** `finalUrl` only when the search ended on one person's own page: `details` then has the site's address alone. */
type AttemptPage = Pick<AttemptProof, 'answer' | 'pageTitle'> & { finalUrl?: string; pageLines?: PageLine[] }

/** Outcomes of a page that named people: what it printed can be about somebody else. */
export const NAMES_PEOPLE = ['found', 'listed', 'read', 'shown']
/** What a look at a listing's page after an opt-out can say. */
const PAGE_CHECKS = ['gone', 'listed', 'unreadable']

/** An attempt as it is read back. Used by the report and by the export (account.ts). */
export function toAttempt(row: typeof peopleSearchAttempts.$inferSelect, cipher: Pick<Cipher, 'decrypt'>): AttemptRecord {
  const d = JSON.parse(cipher.decrypt(row.details)) as AttemptDetails
  const page: AttemptPage = row.page === null ? { answer: null, pageTitle: null } : JSON.parse(cipher.decrypt(row.page))
  return { ...d, ...page, id: row.id, scanId: row.scanId, siteId: row.siteId, listingId: row.listingId, outcome: row.outcome, reason: row.reason, screenshotKey: row.screenshotKey, at: row.at }
}

export interface ListingDetails {
  name: string
  age: number | null
  locations: string[]
  relatives: string[]
  phones: string[]
  reasons: string[]
  /** How strongly it fits (`core.matchListing`): the order listings are shown in. Absent on records made before it was kept. */
  score?: number
  /** The scan that read it knew that many people share the name: a later judgement, with fewer listings to go by, keeps to that. */
  commonName?: boolean
  /**
   * A detail the person gave says this is somebody else. Not shown, not asked and not counted (`isHidden`), but kept
   * until the next scan of its site or `expireUnanswered`: a detail typed wrong and then corrected brings it back.
   */
  ruledOut?: boolean
  /**
   * Only on a listing the customer said is not them: keyed digests of the phones and relatives it showed. They cannot
   * be read back; they only let another listing that shows the same phone or relative be recognised (`personKeys`).
   */
  notMine?: PersonKeys
  /** What the verdict rests on and what it lacks (`core.matchListing`). Absent where it was judged before these were kept. */
  facts?: UsedFact[]
  missing?: MissingFact[]
  /** Only a search engine showed it so far (its name): the site's own page has not been read. */
  engine?: string
  /** Other names its own page gives the same person ("also known as"). Followed only once the listing is theirs. */
  otherNames?: string[]
  /** The searches of its site that showed it, as name and place. A search that is to show it gone asks the same. */
  foundAs?: FoundAs[]
}
/** `place`: "Boise, ID", or null where the site was asked for the name alone. */
export interface FoundAs {
  name: string
  place: string | null
}

/** Keyed digests of phone numbers and of relatives' names (first and last name). */
export interface PersonKeys {
  phones: string[]
  relatives: string[]
}

/** The sentence left in an "Is this you?" card once it is answered or expires. The listing's details are not kept there. */
export const ANSWERED_QUESTION_BODY = 'This question is closed. The listing it showed is not kept here.'

/** Ruled out by the person's details, and not answered since: shown and counted nowhere. */
export const isHidden = (l: Pick<ListingRecord, 'ruledOut' | 'status' | 'approved'>): boolean => !!l.ruledOut && l.status === 'found' && !l.approved

export interface ListingRecord extends ListingDetails {
  id: string
  siteId: string
  listingUrl: string
  verdict: Exclude<MatchVerdict, 'no'>
  status: ListingStatus
  approved: boolean
  approvedAt: number | null
  taskId: string | null
  attempts: number
  retryAt: number | null
  needs: ListingNeeds | null
  submittedAt: number | null
  confirmMailAt: number | null
  /** The form that was sent told the site which record this is (schema.ts). */
  recordKnown: boolean
  /** The form that was sent, or may have been, passed the right-record check (schema.ts). */
  pickChecked: boolean
  /** When the site's form turned our browser away, and when the person got that form on a card (schema.ts). */
  formClosedAt: number | null
  formCardAt: number | null
  /** When the listing's own page was read and no longer showed the person. */
  removedAt: number | null
  /** When it was last seen again after it had been gone. Null: it never came back. */
  returnedAt: number | null
  screenshotKey: string | null
  lastScanId: string | null
  firstSeenAt: number
  lastSeenAt: number
}

export interface OptOutRecord {
  id: string
  listingId: string
  kind: 'opt_out' | 'verify'
  outcome: FillResult['outcome']
  dryRun: boolean
  model: string
  notes: string
  finalUrl: string | null
  screenshotKey: string | null
  /** Null on runs from before it was kept. */
  proof: FillProof | null
  at: number
}

export type SearchHints = SearchHintsInput

/** The statement an adult agreed to when adding someone they act for, exactly as it was shown. */
export interface AttestationRecord {
  profileId: string
  byUserId: string
  relationship: 'child' | 'managed_adult'
  version: string
  text: string
  ip: string | null
  at: number
}

/** Per site, over all customers: how searches went, how opt-outs went, and where listings are stuck. */
export interface PeopleSearchHealth {
  sites: {
    siteId: string
    /** Search outcomes: found, none, blocked, captcha_failed, failed. */
    searches: Record<string, number>
    /** Opt-out form and confirmation-link runs by outcome (dry runs left out). */
    optOuts: Record<string, number>
    /** Listings by status; `manual` is split by what it waits for (`manual:pick`). */
    listings: Record<string, number>
    /** Start of the longest wait among listings submitted but not yet verified gone. */
    oldestWaitingAt: number | null
  }[]
}

export interface PeopleSearchStore {
  // the agent's surface (PeopleSearchAgentStore in @sepia/agent)
  peopleSearchMode(userId: string): Promise<PeopleSearchMode>
  listListings(userId: string, statuses?: readonly ListingStatus[]): Promise<ListingRecord[]>
  getListing(userId: string, id: string): Promise<ListingRecord | null>
  /** Also closes the question whether the listing is still there, when what it asks about is over: another status, or a new request. */
  setListingStatus(userId: string, id: string, status: ListingStatus, extra?: ListingStatusExtra): Promise<void>
  addOptOutRun(userId: string, listingId: string, run: { kind: 'opt_out' | 'verify'; result: FillResult; dryRun: boolean }): Promise<string>
  setListingTask(userId: string, id: string, taskId: string | null): Promise<void>
  /** Writes down that the site's form turned our browser away, or that the person got it on a card. It leaves the listing's status alone. */
  noteForm(userId: string, id: string, at: { closedAt?: number; cardAt?: number | null }): Promise<void>
  /** broker_stats for a site (key `ps:<siteId>`): how searches and opt-outs fare, and the model that last succeeded. */
  recordSiteStat(siteId: string, outcome: FillResult['outcome'] | 'searched' | 'search_failed', model: string): Promise<void>
  // API
  getSearchHints(userId: string): Promise<SearchHints>
  saveSearchHints(userId: string, hints: SearchHints): Promise<void>
  getModeOverride(userId: string): Promise<PeopleSearchMode | null>
  /** Operator only (scripts/people-search-mode.ts): never exposed through the API. */
  setModeOverride(userId: string, mode: PeopleSearchMode | null): Promise<void>
  createScan(userId: string, s: { trigger: ScanRecord['trigger']; mode: PeopleSearchMode; sitesTotal: number }): Promise<string>
  updateScan(userId: string, id: string, patch: Partial<Pick<ScanRecord, 'status' | 'sitesSearched' | 'startedAt' | 'finishedAt' | 'costUsd' | 'round'>>): Promise<void>
  latestScan(userId: string): Promise<ScanRecord | null>
  getScan(userId: string, id: string): Promise<ScanRecord | null>
  /** Start of the newest scan that searched every site (manual or scheduled, not a retry). */
  latestFullScanAt(userId: string): Promise<number | null>
  /** Retry scans queued since a time (the retries a full scan has had). */
  retryScansSince(userId: string, since: number): Promise<number>
  /**
   * Keeps one search of a site with its screenshot, as soon as it is over: what is known of it then survives a scan that is cut off.
   */
  addSearchAttempt(userId: string, a: NewAttempt): Promise<string>
  /** Per site, in the order they ran: the searches of its newest scan, and of the scan its newest result is from (mostly the same). */
  latestAttempts(userId: string): Promise<AttemptRecord[]>
  /** The newest look at each listing's own page. */
  latestPageChecks(userId: string): Promise<AttemptRecord[]>
  /** Per listing, what a search engine showed about it last (outcome `shown`). */
  latestShown(userId: string): Promise<AttemptRecord[]>
  getAttempt(userId: string, id: string): Promise<AttemptRecord | null>
  /** Every look at a listing's own page or at an engine's result for it, oldest first. Nothing is decrypted. */
  pageLooks(userId: string): Promise<{ id: string; listingId: string; outcome: string; at: number }[]>
  /** Rounds that are under way, over all customers. */
  runningRounds(): Promise<{ userId: string; scanId: string; round: RoundState; startedAt: number }[]>
  /** What the search engines answered since a time, over all customers: engine, outcome and time. */
  webSearches(since: number, scanId?: string): Promise<{ engine: string; outcome: string; at: number; /** Of a refusal: 429 is "too many requests", anything else a flat no. */ httpStatus: number | null }[]>
  /** The end of a round: result pages of search engines name strangers, so their text and pictures go. That they were asked stays. */
  forgetWebPages(userId: string, scanId: string): Promise<number>
  /** Domains that look like people-search sites we do not know. Nothing about who was searched for. */
  noteUnknownSites(domains: readonly string[]): Promise<void>
  unknownSites(): Promise<{ domain: string; seen: number; firstSeenAt: number; lastSeenAt: number }[]>
  /**
   * What a scan came to on one site. `attemptId`: the search that decided it, whose screenshot is then the result's.
   * A site keeps the screenshots of one scan: a result that has one deletes those of earlier scans.
   */
  addSiteResult(userId: string, scanId: string, siteId: string, r: { outcome: string; candidates: number; notes: string; finalUrl: string | null; screenshot: string | null; attemptId?: string; steps?: number; costUsd?: number | null; reason?: string; queries?: SiteQuery[] }): Promise<string>
  /** The newest result per site. */
  latestSiteResults(userId: string): Promise<SiteResultRecord[]>
  /** Which searches of the round a result covers and which it does not, once the round is over. */
  setSiteQueries(userId: string, resultId: string, queries: SiteQuery[]): Promise<void>
  /**
   * How each site met our browser since a time, over all customers: scans it answered, and scans it met with a refusal or a human
   * check. Our own outages, and sites that were put off or could not be read, say nothing about that and are not counted.
   */
  siteAnswers(since: number): Promise<{ siteId: string; answered: number; turnedAway: number; lastAt: number; /** How the newest one ended. */ last: string; why: string | null }[]>
  /**
   * When each site was last really searched for this profile, since a time (0: ever). Results with one of `notSearched`
   * outcomes do not count, and neither do searches an outage of ours stopped (`OUTAGES`).
   */
  lastSearchedAt(userId: string, notSearched: readonly string[], since?: number): Promise<Map<string, number>>
  /** Insert or refresh a listing (by profile, site and URL). Returns the record and what it was before. */
  upsertListing(
    userId: string,
    l: { siteId: string; listingUrl: string; verdict: Exclude<MatchVerdict, 'no'>; details: ListingDetails; screenshot: string | null; scanId: string; now: number },
  ): Promise<{ listing: ListingRecord; created: boolean; previous: ListingStatus | null }>
  approveListing(userId: string, id: string, approved: boolean): Promise<void>
  /**
   * Put a listing back to "found, not confirmed, nobody asked": no approval, no card, no retry, a `possible` verdict
   * and `reasons` in place of the old ones. Its opt-out history stays.
   */
  reopenListing(userId: string, id: string, reasons: string[]): Promise<void>
  /** A new judgement of a listing nobody answered yet, from the facts it already showed. One that was ruled out is back. */
  judgeListing(userId: string, id: string, j: { verdict: Exclude<MatchVerdict, 'no'>; score: number; reasons: string[] }): Promise<void>
  /**
   * The person's details say these unanswered listings are somebody else's: hides them (`ListingDetails.ruledOut`) and
   * closes their question. Returns how many.
   */
  ruleOut(userId: string, ids: readonly string[]): Promise<number>
  /**
   * Deletes listings nobody answered that turned out to be somebody else's, with their screenshots and their question.
   * One that was answered or approved meanwhile stays. Returns how many went.
   */
  dropUnanswered(userId: string, ids: readonly string[]): Promise<number>
  findListingByTask(userId: string, taskId: string): Promise<ListingRecord | null>
  listOptOutRuns(userId: string, listingId?: string): Promise<OptOutRecord[]>
  /** Profiles with at least one finished scan (the scheduled scans wake these). */
  profilesWithScans(): Promise<string[]>
  /**
   * "Not me": the listing is someone else's, so what we hold about them shrinks to what stops us asking again and
   * stops their other listings being taken for the customer's: digests of their phones and relatives, which cannot be
   * read back. The name, age, places, relatives, phones, reasons and screenshots are deleted, and so is the text of
   * the question that showed them.
   */
  forgetListing(userId: string, id: string): Promise<void>
  /** Digests of a listing's phones and relatives, to compare with what a "Not me" listing kept. */
  personKeys(of: { phones?: string[]; relatives?: string[] }): PersonKeys
  /**
   * An "Is this you?" card names the person a listing shows, and their age and places. Once it is answered or
   * expires, that text is replaced by a fixed sentence. Other kinds of task are left alone.
   */
  scrubListingQuestion(userId: string, taskId: string): Promise<void>
  /**
   * Deletes "possibly you" listings that were never answered and not seen since `before`, with their screenshots and
   * their question: they are other people's records until proven otherwise.
   */
  expireUnanswered(before: number): Promise<number>
  /** Model spend of a profile's scans since a time, in dollars. */
  scanSpend(userId: string, since: number): Promise<number>
  /** The operator's view of how each site fares across all customers since a time. Counts only, no personal data. */
  peopleSearchHealth(since: number): Promise<PeopleSearchHealth>
  /** Approved listings on one site whose opt-out Sepia gave up on, over all customers: ids only, for the operator's retry. */
  failedListings(siteId: string): Promise<{ userId: string; id: string; formClosedAt: number | null }[]>
  // Who is being searched (apps/api/src/identity.ts)
  /** Notes that an account had a name searched. `name` is hashed here; only the hash is stored. */
  recordSearchedName(accountId: string, name: string): Promise<void>
  /** How many different names an account has had searched since a time, and whether this name is one of them. */
  searchedNames(accountId: string, since: number, name: string): Promise<{ count: number; known: boolean }>
  /** Drops ledger entries not searched since `before` (the limit counts one year). */
  forgetOldNames(before: number): Promise<number>
  saveAttestation(a: AttestationRecord): Promise<void>
  getAttestation(profileId: string): Promise<AttestationRecord | null>
  /** Delete every people-search row of a profile (files go with screenshots/<id>/). Returns counts. */
  deletePeopleSearch(tx: Pick<Db, 'delete'>, userId: string): Promise<Record<string, number>>
}

/** `reason` of a search that never reached the site: our browser or our model was down. */
export const OUTAGES: readonly string[] = ['unreachable', 'browser_error', 'model_error']

const SAFE_ID = /^[A-Za-z0-9_-]+$/

const id = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, '')}`

/** A name as the ledger compares it: letters only, lower-case, so "John  Smith" and "john smith." are one name. */
const nameKey = (name: string) => name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** The URL as a listing's identity: no fragment, no trailing slash, lower-case host. */
export function normalizeListingUrl(url: string): string {
  try {
    const u = new URL(url)
    u.hash = ''
    u.hostname = u.hostname.toLowerCase()
    return u.toString().replace(/\/+$/, '')
  } catch {
    return url.trim()
  }
}

export function createPeopleSearchStore(
  db: Db,
  cipher: Cipher,
  files: { put(key: string, data: Uint8Array): Promise<string | null>; delete?(key: string): Promise<void>; deletePrefix?(prefix: string): Promise<number> },
  now: () => number,
  defaultMode: PeopleSearchMode,
  /** Throws when the profile is being deleted or is gone: a scan still running then stores nothing more. */
  alive: (userId: string) => Promise<void> = async () => {},
): PeopleSearchStore {
  const encJson = (v: unknown) => cipher.encrypt(JSON.stringify(v))
  const decJson = <T>(v: string): T => JSON.parse(cipher.decrypt(v)) as T
  const enc = (v: string | null) => (v == null ? null : cipher.encrypt(v))
  const dec = (v: string | null) => (v == null ? null : cipher.decrypt(v))
  const shot = async (userId: string, name: string, b64: string | null) => (b64 ? files.put(`screenshots/${userId}/ps/${name}.png`, Buffer.from(b64, 'base64')) : null)

  const toListing = (row: typeof peopleSearchListings.$inferSelect): ListingRecord => {
    const d = decJson<ListingDetails>(row.details)
    return {
      id: row.id,
      siteId: row.siteId,
      listingUrl: cipher.decrypt(row.listingUrl),
      name: d.name,
      age: d.age,
      locations: d.locations,
      relatives: d.relatives,
      phones: d.phones,
      reasons: d.reasons,
      ...(d.score !== undefined ? { score: d.score } : {}),
      ...(d.commonName ? { commonName: true } : {}),
      ...(d.otherNames?.length ? { otherNames: d.otherNames } : {}),
      ...(d.foundAs?.length ? { foundAs: d.foundAs } : {}),
      ...(d.ruledOut ? { ruledOut: true } : {}),
      ...(d.notMine ? { notMine: d.notMine } : {}),
      ...(d.facts ? { facts: d.facts } : {}),
      ...(d.missing ? { missing: d.missing } : {}),
      ...(d.engine ? { engine: d.engine } : {}),
      verdict: row.verdict,
      status: row.status as ListingStatus,
      approved: row.approvedAt != null,
      approvedAt: row.approvedAt,
      taskId: row.taskId,
      attempts: row.attempts,
      retryAt: row.retryAt,
      needs: row.needs as ListingNeeds | null,
      submittedAt: row.submittedAt,
      confirmMailAt: row.confirmMailAt,
      recordKnown: row.recordKnown,
      pickChecked: row.pickChecked,
      formClosedAt: row.formClosedAt,
      formCardAt: row.formCardAt,
      removedAt: row.removedAt,
      returnedAt: row.returnedAt,
      screenshotKey: row.screenshotKey,
      lastScanId: row.lastScanId,
      firstSeenAt: row.firstSeenAt,
      lastSeenAt: row.lastSeenAt,
    }
  }
  const toScan = (row: typeof peopleSearchScans.$inferSelect): ScanRecord => ({
    id: row.id,
    trigger: row.trigger,
    mode: row.mode as PeopleSearchMode,
    status: row.status,
    sitesTotal: row.sitesTotal,
    sitesSearched: row.sitesSearched,
    costUsd: row.costMicros / 1_000_000,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    round: row.round,
  })

  /**
   * A results page shows every namesake, so a site keeps the screenshots of one scan only (`keep`). The line quoted
   * from a page that listed people goes with them.
   */
  async function forgetEarlierPictures(userId: string, siteId: string, keep: string) {
    const [results, attempts] = [peopleSearchResults, peopleSearchAttempts]
    const kept = new Set((await db.select({ key: attempts.screenshotKey }).from(attempts).where(and(eq(attempts.userId, userId), eq(attempts.siteId, siteId), isNull(attempts.listingId), eq(attempts.scanId, keep)))).map((r) => r.key))
    const oldResults = (await db.select({ id: results.id, key: results.screenshotKey }).from(results).where(and(eq(results.userId, userId), eq(results.siteId, siteId), isNotNull(results.screenshotKey)))).filter((r) => !kept.has(r.key))
    const old = and(eq(attempts.userId, userId), eq(attempts.siteId, siteId), isNull(attempts.listingId), ne(attempts.scanId, keep))
    const oldAttempts = await db.select({ scanId: attempts.scanId, key: attempts.screenshotKey }).from(attempts).where(and(old, isNotNull(attempts.screenshotKey)))
    for (const key of new Set([...oldResults, ...oldAttempts].map((r) => r.key!))) await files.delete?.(key)
    // The whole folder of an earlier scan: also a picture whose row was never written because the process died.
    for (const scanId of new Set(oldAttempts.map((r) => r.scanId))) if (SAFE_ID.test(scanId)) await files.deletePrefix?.(`screenshots/${userId}/ps/results/${siteId}/${scanId}/`)
    if (oldResults.length) await db.update(results).set({ screenshotKey: null }).where(inArray(results.id, oldResults.map((r) => r.id)))
    await db.update(attempts).set({ screenshotKey: null, page: sql`case when ${attempts.outcome} = 'found' then null else ${attempts.page} end` }).where(and(old, or(isNotNull(attempts.screenshotKey), and(eq(attempts.outcome, 'found'), isNotNull(attempts.page)))))
  }

  /**
   * "Not me": the record of the site's searches keeps nothing that can be about that person. The line and the title from
   * pages that listed people go; so does the picture of a search that ended on the listing's own page, and every look at it.
   */
  async function forgetInSearches(userId: string, l: { id: string; siteId: string; listingUrl: string }) {
    const t = peopleSearchAttempts
    await db.delete(t).where(and(eq(t.userId, userId), eq(t.listingId, l.id)))
    const mine = and(eq(t.userId, userId), eq(t.siteId, l.siteId), eq(t.outcome, 'found'), isNotNull(t.page))
    for (const row of await db.select().from(t).where(mine)) {
      if (!row.screenshotKey || normalizeListingUrl(toAttempt(row, cipher).finalUrl ?? '') !== normalizeListingUrl(l.listingUrl)) continue
      await files.delete?.(row.screenshotKey)
      await db.update(t).set({ screenshotKey: null }).where(eq(t.id, row.id))
      await db.update(peopleSearchResults).set({ screenshotKey: null }).where(and(eq(peopleSearchResults.userId, userId), eq(peopleSearchResults.screenshotKey, row.screenshotKey)))
    }
    await db.update(t).set({ page: null }).where(mine)
  }

  async function getModeOverride(userId: string) {
    const [row] = await db.select({ mode: peopleSearchProfiles.mode }).from(peopleSearchProfiles).where(eq(peopleSearchProfiles.userId, userId))
    return row?.mode ?? null
  }
  const digits = (phone: string) => phone.replace(/\D/g, '').slice(-10)
  const personKeys = (of: { phones?: string[]; relatives?: string[] }): PersonKeys => ({
    phones: (of.phones ?? []).map(digits).filter((d) => d.length === 10).map((d) => cipher.digest(`phone|${d}`)),
    // First and last name, as the matcher compares relatives: a middle name or initial does not make another person.
    relatives: (of.relatives ?? []).map((r) => nameParts(r)).filter((p) => !!p).map((p) => cipher.digest(`name|${p.first} ${p.last.join('')}`)),
  })
  /** The card that asks the person whether a listing is still there: over once something else has settled that. */
  async function closeLook(tx: Pick<Db, 'update'>, userId: string, lid: string) {
    await tx
      .update(tasks)
      .set({ status: 'dismissed', resolvedAt: now() })
      .where(and(eq(tasks.userId, userId), eq(tasks.status, 'open'), sql`${tasks.options} @> ${JSON.stringify([LOOK_ANSWERS.up])}::jsonb`, sql`${tasks.id} = (select ${peopleSearchListings.taskId} from ${peopleSearchListings} where ${peopleSearchListings.userId} = ${userId} and ${peopleSearchListings.id} = ${lid})`))
  }
  async function scrubListingQuestion(userId: string, taskId: string) {
    await db.update(tasks).set({ body: cipher.encrypt(ANSWERED_QUESTION_BODY) }).where(and(eq(tasks.userId, userId), eq(tasks.id, taskId), eq(tasks.kind, 'confirm_listing')))
  }
  /** Closes a listing's "Is this you?" unanswered, with what it said about the person. */
  async function closeQuestion(userId: string, taskId: string) {
    await db.update(tasks).set({ status: 'dismissed', resolvedAt: now() }).where(and(eq(tasks.userId, userId), eq(tasks.id, taskId), eq(tasks.status, 'open')))
    await scrubListingQuestion(userId, taskId)
  }
  /** What goes with a deleted "possibly you" listing: its screenshots and its question. */
  async function cleanUp(gone: readonly { id: string; userId: string; taskId: string | null }[], why: StopWhy) {
    for (const g of gone) {
      await forgetListingsInCase(db, g.userId, [g.id], why, now())
      await forgetSightings(g.userId, g.id)
      if (/^[A-Za-z0-9_-]+$/.test(g.userId)) await files.deletePrefix?.(`screenshots/${g.userId}/ps/${g.id}/`)
      if (g.taskId) await closeQuestion(g.userId, g.taskId)
    }
    return gone.length
  }
  /** Rewrites the facts and verdict of a listing nobody answered. One answered or approved meanwhile stays as it is: false. */
  async function rejudge(userId: string, lid: string, verdict: Exclude<MatchVerdict, 'no'>, patch: Partial<ListingDetails>): Promise<boolean> {
    const open = and(eq(peopleSearchListings.userId, userId), eq(peopleSearchListings.id, lid), eq(peopleSearchListings.status, 'found'), isNull(peopleSearchListings.approvedAt))
    const [row] = await db.select({ details: peopleSearchListings.details }).from(peopleSearchListings).where(open)
    if (!row) return false
    const details = encJson({ ...decJson<ListingDetails>(row.details), ...patch })
    return (await db.update(peopleSearchListings).set({ details, verdict, updatedAt: now() }).where(open).returning({ k: peopleSearchListings.id })).length > 0
  }
  /** The scan showed this listing. One row a scan, whatever number of its searches did. */
  async function sighted(userId: string, l: { scanId: string; listingId: string; siteId: string; verdict: Exclude<MatchVerdict, 'no'>; now: number }) {
    await db
      .insert(peopleSearchSightings)
      .values({ scanId: l.scanId, listingId: l.listingId, userId, siteId: l.siteId, verdict: l.verdict, at: l.now })
      .onConflictDoUpdate({ target: [peopleSearchSightings.scanId, peopleSearchSightings.listingId], set: { verdict: l.verdict } })
  }
  const forgetSightings = (userId: string, listingId: string) => db.delete(peopleSearchSightings).where(and(eq(peopleSearchSightings.userId, userId), eq(peopleSearchSightings.listingId, listingId)))
  const goneFields = { id: peopleSearchListings.id, userId: peopleSearchListings.userId, taskId: peopleSearchListings.taskId }
  async function getListing(userId: string, lid: string) {
    const [row] = await db.select().from(peopleSearchListings).where(and(eq(peopleSearchListings.userId, userId), eq(peopleSearchListings.id, lid)))
    return row ? toListing(row) : null
  }

  return {
    async peopleSearchMode(userId) {
      return (await getModeOverride(userId)) ?? defaultMode
    },
    getModeOverride,
    async setModeOverride(userId, mode) {
      await db
        .insert(peopleSearchProfiles)
        .values({ userId, mode, updatedAt: now() })
        .onConflictDoUpdate({ target: peopleSearchProfiles.userId, set: { mode, updatedAt: now() } })
    },
    async getSearchHints(userId) {
      const [row] = await db.select({ hints: peopleSearchProfiles.hints }).from(peopleSearchProfiles).where(eq(peopleSearchProfiles.userId, userId))
      return row?.hints ? decJson<SearchHints>(row.hints) : {}
    },
    async saveSearchHints(userId, hints) {
      const value = encJson(hints)
      await db.transaction(async (tx) => {
        await tx
          .insert(peopleSearchProfiles)
          .values({ userId, hints: value, updatedAt: now() })
          .onConflictDoUpdate({ target: peopleSearchProfiles.userId, set: { hints: value, updatedAt: now() } })
        // After their no to search engines no query goes on from this moment, also one that waits or runs.
        if (hints.webSearch === false) await stopWebSearches(tx, userId, now())
      })
    },

    async listListings(userId, statuses) {
      const where = statuses?.length ? and(eq(peopleSearchListings.userId, userId), inArray(peopleSearchListings.status, [...statuses])) : eq(peopleSearchListings.userId, userId)
      const rows = await db.select().from(peopleSearchListings).where(where).orderBy(peopleSearchListings.siteId, peopleSearchListings.firstSeenAt)
      return rows.map(toListing)
    },
    getListing,
    async setListingStatus(userId, lid, status, extra = {}) {
      const set: Partial<typeof peopleSearchListings.$inferInsert> = { status, updatedAt: now() }
      if (extra.attempts !== undefined) set.attempts = extra.attempts
      if (extra.retryAt !== undefined) set.retryAt = extra.retryAt
      if (extra.needs !== undefined) set.needs = extra.needs
      if (extra.submittedAt !== undefined) set.submittedAt = extra.submittedAt
      if (extra.confirmMailAt !== undefined) set.confirmMailAt = extra.confirmMailAt
      if (extra.recordKnown !== undefined) set.recordKnown = extra.recordKnown
      if (extra.pickChecked !== undefined) set.pickChecked = extra.pickChecked
      if (extra.returnedAt !== undefined) set.returnedAt = extra.returnedAt
      // "removed" is a claim: it carries the time the listing's page was read and found gone.
      set.removedAt = status === 'removed' && !extra.unproven ? now() : null
      if (!ASKED.includes(status) || extra.submittedAt != null) await closeLook(db, userId, lid)
      await db.update(peopleSearchListings).set(set).where(and(eq(peopleSearchListings.userId, userId), eq(peopleSearchListings.id, lid)))
    },
    async recordSiteStat(siteId, outcome, model) {
      const t = now()
      const inc = {
        formSubmitted: outcome === 'submitted' ? 1 : 0,
        formFailed: outcome !== 'submitted' && outcome !== 'searched' && outcome !== 'captcha_failed' ? 1 : 0,
        captchaFailed: outcome === 'captcha_failed' ? 1 : 0,
      }
      // A form that code sent by itself says nothing about a model.
      const best = (outcome === 'submitted' || outcome === 'searched') && model !== RECIPE_MODEL ? model : null
      await db
        .insert(brokerStats)
        .values({ brokerId: `ps:${siteId}`, ...inc, bestModel: best, updatedAt: t })
        .onConflictDoUpdate({
          target: brokerStats.brokerId,
          set: {
            formSubmitted: sql`${brokerStats.formSubmitted} + ${inc.formSubmitted}`,
            formFailed: sql`${brokerStats.formFailed} + ${inc.formFailed}`,
            captchaFailed: sql`${brokerStats.captchaFailed} + ${inc.captchaFailed}`,
            bestModel: best ? best : sql`${brokerStats.bestModel}`,
            updatedAt: t,
          },
        })
    },
    async approveListing(userId, lid, approved) {
      await db.transaction(async (tx) => {
        if (!approved) {
          await stopForListing(tx, userId, lid, now())
          await closeLook(tx, userId, lid)
        }
        await tx
          .update(peopleSearchListings)
          .set({ approvedAt: approved ? now() : null, updatedAt: now() })
          .where(and(eq(peopleSearchListings.userId, userId), eq(peopleSearchListings.id, lid)))
      })
    },
    async reopenListing(userId, lid, reasons) {
      const [row] = await db.select({ details: peopleSearchListings.details }).from(peopleSearchListings).where(and(eq(peopleSearchListings.userId, userId), eq(peopleSearchListings.id, lid)))
      if (!row) return
      const details = encJson({ ...decJson<ListingDetails>(row.details), reasons, facts: undefined, missing: undefined })
      await db.transaction(async (tx) => {
        await stopForListing(tx, userId, lid, now())
        await closeLook(tx, userId, lid)
        await tx
          .update(peopleSearchListings)
          .set({ status: 'found', verdict: 'possible', approvedAt: null, taskId: null, attempts: 0, retryAt: null, needs: null, recordKnown: false, pickChecked: false, formCardAt: null, details, updatedAt: now() })
          .where(and(eq(peopleSearchListings.userId, userId), eq(peopleSearchListings.id, lid)))
      })
    },
    async noteForm(userId, lid, { closedAt, cardAt }) {
      await db
        .update(peopleSearchListings)
        .set({ ...(closedAt !== undefined ? { formClosedAt: closedAt } : {}), ...(cardAt !== undefined ? { formCardAt: cardAt } : {}), updatedAt: now() })
        .where(and(eq(peopleSearchListings.userId, userId), eq(peopleSearchListings.id, lid)))
    },
    async setListingTask(userId, lid, taskId) {
      await db.update(peopleSearchListings).set({ taskId, updatedAt: now() }).where(and(eq(peopleSearchListings.userId, userId), eq(peopleSearchListings.id, lid)))
    },
    async findListingByTask(userId, taskId) {
      const [row] = await db.select().from(peopleSearchListings).where(and(eq(peopleSearchListings.userId, userId), eq(peopleSearchListings.taskId, taskId)))
      return row ? toListing(row) : null
    },
    async upsertListing(userId, l) {
      await alive(userId)
      const listingKey = cipher.digest(`${l.siteId}|${normalizeListingUrl(l.listingUrl)}`)
      const [existing] = await db
        .select()
        .from(peopleSearchListings)
        .where(and(eq(peopleSearchListings.userId, userId), eq(peopleSearchListings.siteId, l.siteId), eq(peopleSearchListings.listingKey, listingKey)))
      if (existing?.status === 'rejected') {
        // The person said this listing is not them. It describes a stranger, so nothing about it is stored again:
        // no details, no screenshot. Only that it was seen (the row keeps the keyed hash, so it is not asked again).
        await db
          .update(peopleSearchListings)
          .set({ lastScanId: l.scanId, lastSeenAt: l.now })
          .where(and(eq(peopleSearchListings.userId, userId), eq(peopleSearchListings.id, existing.id)))
        return { listing: (await getListing(userId, existing.id))!, created: false, previous: 'rejected' }
      }
      const listingId = existing?.id ?? id('lst')
      // A folder per listing, so a listing that turns out to be someone else's can have its screenshots deleted.
      const fresh = await shot(userId, `${listingId}/${l.now}`, l.screenshot)
      const screenshotKey = fresh ?? existing?.screenshotKey ?? null
      const details = encJson(l.details)
      if (existing) {
        await db
          .update(peopleSearchListings)
          .set({ details, verdict: l.verdict, screenshotKey, lastScanId: l.scanId, lastSeenAt: l.now, updatedAt: l.now })
          .where(and(eq(peopleSearchListings.userId, userId), eq(peopleSearchListings.id, existing.id)))
        await sighted(userId, { ...l, listingId })
        // One screenshot per listing: the one a new scan replaced is deleted, not left behind in storage.
        if (fresh && existing.screenshotKey && existing.screenshotKey !== fresh) await files.delete?.(existing.screenshotKey).catch(() => {})
        return { listing: (await getListing(userId, existing.id))!, created: false, previous: existing.status as ListingStatus }
      }
      await db.insert(peopleSearchListings).values({
        id: listingId,
        userId,
        siteId: l.siteId,
        listingKey,
        listingUrl: cipher.encrypt(normalizeListingUrl(l.listingUrl)),
        details,
        verdict: l.verdict,
        status: 'found',
        screenshotKey,
        lastScanId: l.scanId,
        firstSeenAt: l.now,
        lastSeenAt: l.now,
        updatedAt: l.now,
      })
      await sighted(userId, { ...l, listingId })
      return { listing: (await getListing(userId, listingId))!, created: true, previous: null }
    },

    async createScan(userId, s) {
      await alive(userId)
      const scanId = id('scan')
      await db.insert(peopleSearchScans).values({ id: scanId, userId, trigger: s.trigger, mode: s.mode, status: 'queued', sitesTotal: s.sitesTotal, startedAt: now() })
      return scanId
    },
    async updateScan(userId, scanId, { costUsd, ...rest }) {
      const patch = { ...rest, ...(costUsd !== undefined ? { costMicros: Math.round(costUsd * 1_000_000) } : {}) }
      if (!Object.keys(patch).length) return
      await db.update(peopleSearchScans).set(patch).where(and(eq(peopleSearchScans.userId, userId), eq(peopleSearchScans.id, scanId)))
    },
    async latestScan(userId) {
      const [row] = await db.select().from(peopleSearchScans).where(eq(peopleSearchScans.userId, userId)).orderBy(desc(peopleSearchScans.startedAt)).limit(1)
      return row ? toScan(row) : null
    },
    async getScan(userId, scanId) {
      const [row] = await db.select().from(peopleSearchScans).where(and(eq(peopleSearchScans.userId, userId), eq(peopleSearchScans.id, scanId)))
      return row ? toScan(row) : null
    },
    async latestFullScanAt(userId) {
      const [row] = await db
        .select({ at: peopleSearchScans.startedAt })
        .from(peopleSearchScans)
        .where(and(eq(peopleSearchScans.userId, userId), sql`${peopleSearchScans.trigger} <> 'retry'`))
        .orderBy(desc(peopleSearchScans.startedAt))
        .limit(1)
      return row?.at ?? null
    },
    async retryScansSince(userId, since) {
      const [row] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(peopleSearchScans)
        .where(and(eq(peopleSearchScans.userId, userId), eq(peopleSearchScans.trigger, 'retry'), sql`${peopleSearchScans.startedAt} >= ${since}`))
      return row?.n ?? 0
    },
    async addSearchAttempt(userId, a) {
      await alive(userId)
      const aid = id('psa')
      const safe = SAFE_ID.test(userId) && SAFE_ID.test(a.scanId) && /^[a-z0-9-]+$/.test(a.siteId)
      // A look at a listing's own page is kept in the listing's folder, and goes with it.
      const screenshotKey = await shot(userId, a.listingId && SAFE_ID.test(a.listingId) ? `${a.listingId}/checks/${aid}` : safe ? `results/${a.siteId}/${a.scanId}/${aid}` : aid, a.screenshot)
      const { answer, pageTitle, ...proof } = a.proof
      const page: AttemptPage = { answer, pageTitle, ...(a.page?.lines.length ? { pageLines: a.page.lines } : {}) }
      if (proof.finalUrl && a.listed?.some((url) => normalizeListingUrl(url) === normalizeListingUrl(proof.finalUrl!))) {
        page.finalUrl = proof.finalUrl
        proof.finalUrl = `${new URL(proof.finalUrl).origin}/`
      }
      const screenshotSha256 = a.screenshot ? createHash('sha256').update(Buffer.from(a.screenshot, 'base64')).digest('hex') : null
      const details: AttemptDetails = { ...proof, label: a.label, notes: a.notes, ...(a.why ? { why: a.why } : {}), screenshotSha256, ...(a.page ? { pageHash: a.page.textHash } : {}) }
      await db.insert(peopleSearchAttempts).values({ id: aid, userId, scanId: a.scanId, siteId: a.siteId, listingId: a.listingId ?? null, outcome: a.outcome, reason: a.reason || null, details: encJson(details), page: answer === null && pageTitle === null && !page.finalUrl && !page.pageLines ? null : encJson(page), screenshotKey, at: now() })
      return aid
    },
    async latestAttempts(userId) {
      const [t, r] = [peopleSearchAttempts, peopleSearchResults]
      const [newest, decided] = await Promise.all([
        db.selectDistinctOn([t.siteId], { siteId: t.siteId, scanId: t.scanId }).from(t).where(and(eq(t.userId, userId), isNull(t.listingId))).orderBy(t.siteId, desc(t.seq)),
        db.selectDistinctOn([r.siteId], { siteId: r.siteId, scanId: r.scanId }).from(r).where(eq(r.userId, userId)).orderBy(r.siteId, desc(r.at)),
      ])
      const wanted = new Set([...newest, ...decided].map((x) => `${x.siteId}|${x.scanId}`))
      if (!newest.length) return []
      const rows = await db.select().from(t).where(and(eq(t.userId, userId), isNull(t.listingId), inArray(t.scanId, [...new Set([...newest, ...decided].map((x) => x.scanId))]))).orderBy(asc(t.seq))
      return rows.filter((x) => wanted.has(`${x.siteId}|${x.scanId}`)).map((x) => toAttempt(x, cipher))
    },
    async latestPageChecks(userId) {
      const t = peopleSearchAttempts
      const rows = await db.selectDistinctOn([t.listingId]).from(t).where(and(eq(t.userId, userId), isNotNull(t.listingId), inArray(t.outcome, PAGE_CHECKS))).orderBy(t.listingId, desc(t.seq))
      return rows.map((x) => toAttempt(x, cipher))
    },
    async latestShown(userId) {
      const t = peopleSearchAttempts
      const rows = await db.selectDistinctOn([t.listingId]).from(t).where(and(eq(t.userId, userId), isNotNull(t.listingId), eq(t.outcome, 'shown'))).orderBy(t.listingId, desc(t.seq))
      return rows.map((x) => toAttempt(x, cipher))
    },
    async getAttempt(userId, aid) {
      const [row] = await db.select().from(peopleSearchAttempts).where(and(eq(peopleSearchAttempts.userId, userId), eq(peopleSearchAttempts.id, aid)))
      return row ? toAttempt(row, cipher) : null
    },
    async pageLooks(userId) {
      const t = peopleSearchAttempts
      const rows = await db.select({ id: t.id, listingId: t.listingId, outcome: t.outcome, at: t.at }).from(t).where(and(eq(t.userId, userId), isNotNull(t.listingId))).orderBy(asc(t.seq))
      return rows.map((r) => ({ ...r, listingId: r.listingId! }))
    },
    async runningRounds() {
      const t = peopleSearchScans
      const rows = await db.select({ userId: t.userId, scanId: t.id, round: t.round, startedAt: t.startedAt }).from(t).where(and(eq(t.status, 'running'), isNotNull(t.round))).orderBy(asc(t.startedAt))
      return rows.map((r) => ({ ...r, round: r.round! }))
    },
    async webSearches(since, scanId) {
      const t = peopleSearchAttempts
      const rows = await db.select({ siteId: t.siteId, outcome: t.outcome, at: t.at, details: t.details }).from(t).where(and(sql`${t.siteId} like 'web-%'`, isNull(t.listingId), gte(t.at, since), scanId ? eq(t.scanId, scanId) : undefined)).orderBy(asc(t.seq))
      return rows.map((r) => ({ engine: r.siteId.slice(4), outcome: r.outcome, at: r.at, httpStatus: r.outcome === 'blocked' ? (decJson<AttemptDetails>(r.details).httpStatus ?? null) : null }))
    },
    async forgetWebPages(userId, scanId) {
      const t = peopleSearchAttempts
      const mine = and(eq(t.userId, userId), eq(t.scanId, scanId), sql`${t.siteId} like 'web-%'`, isNull(t.listingId), or(isNotNull(t.page), isNotNull(t.screenshotKey)))
      const rows = await db.select({ key: t.screenshotKey }).from(t).where(mine)
      for (const r of rows) if (r.key) await files.delete?.(r.key)
      await db.update(t).set({ page: null, screenshotKey: null }).where(mine)
      return rows.length
    },
    async noteUnknownSites(domains) {
      const t = now()
      for (const domain of new Set(domains)) await db.insert(unknownSites).values({ domain, firstSeenAt: t, lastSeenAt: t }).onConflictDoUpdate({ target: unknownSites.domain, set: { seen: sql`${unknownSites.seen} + 1`, lastSeenAt: t } })
    },
    unknownSites: () => db.select().from(unknownSites).orderBy(desc(unknownSites.seen), desc(unknownSites.lastSeenAt)).limit(200),

    async addSiteResult(userId, scanId, siteId, r) {
      await alive(userId)
      const rid = id('psr')
      const safe = SAFE_ID.test(userId) && /^[a-z0-9-]+$/.test(siteId)
      // The deciding search has its picture already: the result names that file, it does not keep a second one.
      const [decided] = r.attemptId ? await db.select({ key: peopleSearchAttempts.screenshotKey, details: peopleSearchAttempts.details }).from(peopleSearchAttempts).where(and(eq(peopleSearchAttempts.userId, userId), eq(peopleSearchAttempts.id, r.attemptId))) : []
      if (safe && (r.screenshot || decided?.key)) await forgetEarlierPictures(userId, siteId, scanId)
      const screenshotKey = decided?.key ?? (await shot(userId, safe ? `results/${siteId}/${rid}` : rid, r.screenshot))
      // As the search keeps it: a stranger's own page is not named here either.
      const proof = decided && decJson<AttemptDetails>(decided.details)
      if (proof) r = { ...r, finalUrl: proof.finalUrl }
      await db.insert(peopleSearchResults).values({ id: rid, userId, scanId, siteId, outcome: r.outcome, candidates: r.candidates, notes: cipher.encrypt(r.notes), finalUrl: enc(r.finalUrl), queries: r.queries?.length ? encJson(r.queries) : null, screenshotKey, reason: r.reason || null, why: proof?.why ?? null, steps: r.steps ?? null, costUsd: r.costUsd ?? null, at: now() })
      return rid
    },
    async latestSiteResults(userId) {
      const rows = await db
        .selectDistinctOn([peopleSearchResults.siteId])
        .from(peopleSearchResults)
        .where(eq(peopleSearchResults.userId, userId))
        .orderBy(peopleSearchResults.siteId, desc(peopleSearchResults.at))
      return rows.map((r) => ({ id: r.id, scanId: r.scanId, siteId: r.siteId, outcome: r.outcome, candidates: r.candidates, notes: cipher.decrypt(r.notes), finalUrl: dec(r.finalUrl), reason: r.reason, why: r.why, queries: r.queries ? decJson<SiteQuery[]>(r.queries) : [], screenshotKey: r.screenshotKey, at: r.at }))
    },
    async setSiteQueries(userId, resultId, queries) {
      await db.update(peopleSearchResults).set({ queries: encJson(queries) }).where(and(eq(peopleSearchResults.userId, userId), eq(peopleSearchResults.id, resultId)))
    },
    async siteAnswers(since) {
      const r = peopleSearchResults
      const last = db
        .selectDistinctOn([r.scanId, r.siteId], { siteId: r.siteId, outcome: r.outcome, why: r.why, at: r.at })
        .from(r)
        .where(and(gte(r.at, since), inArray(r.outcome, ['found', 'none', 'captcha_failed', 'blocked']), or(isNull(r.reason), notInArray(r.reason, [...OUTAGES]))))
        .orderBy(r.scanId, r.siteId, desc(r.at))
        .as('last')
      const rows = await db.select({ siteId: last.siteId, answered: sql<number>`(count(*) filter (where ${last.outcome} in ('found', 'none')))::int`, turnedAway: sql<number>`(count(*) filter (where ${last.outcome} in ('captcha_failed', 'blocked')))::int`, lastAt: sql<string>`max(${last.at})`, last: sql<string>`(array_agg(${last.outcome} order by ${last.at} desc))[1]`, why: sql<string | null>`(array_agg(${last.why} order by ${last.at} desc))[1]` }).from(last).groupBy(last.siteId)
      return rows.map((x) => ({ ...x, lastAt: Number(x.lastAt) }))
    },
    async lastSearchedAt(userId, notSearched, since = 0) {
      const rows = await db
        .select({ siteId: peopleSearchResults.siteId, at: sql<string>`max(${peopleSearchResults.at})` })
        .from(peopleSearchResults)
        .where(and(eq(peopleSearchResults.userId, userId), gte(peopleSearchResults.at, since), or(isNull(peopleSearchResults.reason), notInArray(peopleSearchResults.reason, [...OUTAGES])), notInArray(peopleSearchResults.outcome, [...notSearched])))
        .groupBy(peopleSearchResults.siteId)
      return new Map(rows.map((r) => [r.siteId, Number(r.at)]))
    },

    async addOptOutRun(userId, listingId, run) {
      await alive(userId)
      const rid = id('pso')
      const screenshotKey = await shot(userId, rid, run.result.screenshot)
      await db.insert(peopleSearchOptOuts).values({
        id: rid,
        userId,
        listingId,
        kind: run.kind,
        outcome: run.result.outcome,
        dryRun: run.dryRun,
        model: run.result.model,
        notes: cipher.encrypt(run.result.notes),
        finalUrl: enc(run.result.finalUrl),
        screenshotKey,
        steps: run.result.steps,
        costUsd: run.result.costUsd ?? null,
        proof: run.result.proof ? encJson(run.result.proof) : null,
        at: now(),
      })
      return rid
    },
    async listOptOutRuns(userId, listingId) {
      const where = listingId ? and(eq(peopleSearchOptOuts.userId, userId), eq(peopleSearchOptOuts.listingId, listingId)) : eq(peopleSearchOptOuts.userId, userId)
      const rows = await db.select().from(peopleSearchOptOuts).where(where).orderBy(peopleSearchOptOuts.at)
      return rows.map((r) => ({ id: r.id, listingId: r.listingId, kind: r.kind, outcome: r.outcome as FillResult['outcome'], dryRun: r.dryRun, model: r.model, notes: cipher.decrypt(r.notes), finalUrl: dec(r.finalUrl), screenshotKey: r.screenshotKey, proof: r.proof ? decJson<FillProof>(r.proof) : null, at: r.at }))
    },

    async profilesWithScans() {
      const rows = await db.selectDistinct({ userId: peopleSearchScans.userId }).from(peopleSearchScans).where(sql`${peopleSearchScans.status} not in ('queued', 'running')`)
      return rows.map((r) => r.userId)
    },

    personKeys,
    scrubListingQuestion,
    async forgetListing(userId, lid) {
      const l = await getListing(userId, lid)
      if (!l) return
      // Taking back "Not me" and saying it again must not lose the digests: the details are already gone by then.
      const before = l.notMine ?? { phones: [], relatives: [] }
      const now_ = personKeys(l)
      const notMine = { phones: [...new Set([...before.phones, ...now_.phones])], relatives: [...new Set([...before.relatives, ...now_.relatives])] }
      const kept: ListingDetails = { name: '', age: null, locations: [], relatives: [], phones: [], reasons: [], notMine }
      await db
        .update(peopleSearchListings)
        .set({ details: encJson(kept), screenshotKey: null, updatedAt: now() })
        .where(and(eq(peopleSearchListings.userId, userId), eq(peopleSearchListings.id, lid)))
      if (l.taskId) await scrubListingQuestion(userId, l.taskId)
      await forgetInSearches(userId, l)
      await forgetListingsInCase(db, userId, [lid], 'not_theirs', now())
      await forgetSightings(userId, lid)
      if (/^[A-Za-z0-9_-]+$/.test(userId) && /^[A-Za-z0-9_-]+$/.test(lid)) await files.deletePrefix?.(`screenshots/${userId}/ps/${lid}/`)
    },
    async expireUnanswered(before) {
      const gone = await db
        .delete(peopleSearchListings)
        .where(and(eq(peopleSearchListings.status, 'found'), eq(peopleSearchListings.verdict, 'possible'), isNull(peopleSearchListings.approvedAt), lt(peopleSearchListings.lastSeenAt, before)))
        .returning(goneFields)
      return cleanUp(gone, 'listing_gone')
    },
    async judgeListing(userId, lid, j) {
      await rejudge(userId, lid, j.verdict, { reasons: j.reasons, score: j.score, ruledOut: undefined, facts: undefined, missing: undefined })
    },
    async ruleOut(userId, ids) {
      let n = 0
      for (const lid of ids) {
        // `possible`, whatever it was: expireUnanswered then deletes it if no scan does.
        if (!(await rejudge(userId, lid, 'possible', { ruledOut: true }))) continue
        const l = await getListing(userId, lid)
        if (l?.taskId) await closeQuestion(userId, l.taskId)
        n++
      }
      return n
    },
    async dropUnanswered(userId, ids) {
      if (!ids.length) return 0
      const gone = await db
        .delete(peopleSearchListings)
        .where(and(eq(peopleSearchListings.userId, userId), inArray(peopleSearchListings.id, [...ids]), eq(peopleSearchListings.status, 'found'), isNull(peopleSearchListings.approvedAt)))
        .returning(goneFields)
      return cleanUp(gone, 'not_theirs')
    },
    async scanSpend(userId, since) {
      const [row] = await db
        .select({ micros: sql<number>`coalesce(sum(${peopleSearchScans.costMicros}), 0)`.mapWith(Number) })
        .from(peopleSearchScans)
        .where(and(eq(peopleSearchScans.userId, userId), gte(peopleSearchScans.startedAt, since)))
      return (row?.micros ?? 0) / 1_000_000
    },
    async peopleSearchHealth(since) {
      const n = sql<number>`count(*)::int`
      const [searches, optOuts, listings] = await Promise.all([
        db.select({ siteId: peopleSearchResults.siteId, key: peopleSearchResults.outcome, n }).from(peopleSearchResults).where(gte(peopleSearchResults.at, since)).groupBy(peopleSearchResults.siteId, peopleSearchResults.outcome),
        db
          .select({ siteId: peopleSearchListings.siteId, kind: peopleSearchOptOuts.kind, key: peopleSearchOptOuts.outcome, n })
          .from(peopleSearchOptOuts)
          .innerJoin(peopleSearchListings, and(eq(peopleSearchListings.id, peopleSearchOptOuts.listingId), eq(peopleSearchListings.userId, peopleSearchOptOuts.userId)))
          .where(and(gte(peopleSearchOptOuts.at, since), eq(peopleSearchOptOuts.dryRun, false)))
          .groupBy(peopleSearchListings.siteId, peopleSearchOptOuts.kind, peopleSearchOptOuts.outcome),
        db
          .select({ siteId: peopleSearchListings.siteId, status: peopleSearchListings.status, needs: peopleSearchListings.needs, n, oldest: sql<number | null>`min(${peopleSearchListings.submittedAt})`.mapWith(Number) })
          .from(peopleSearchListings)
          .groupBy(peopleSearchListings.siteId, peopleSearchListings.status, peopleSearchListings.needs),
      ])
      const sites = new Map<string, PeopleSearchHealth['sites'][number]>()
      const at = (siteId: string) => {
        let s = sites.get(siteId)
        if (!s) sites.set(siteId, (s = { siteId, searches: {}, optOuts: {}, listings: {}, oldestWaitingAt: null }))
        return s
      }
      const add = (into: Record<string, number>, key: string, count: number) => (into[key] = (into[key] ?? 0) + count)
      for (const r of searches) add(at(r.siteId).searches, r.key, r.n)
      for (const r of optOuts) add(at(r.siteId).optOuts, r.kind === 'verify' ? `link ${r.key}` : r.key, r.n)
      for (const r of listings) {
        const s = at(r.siteId)
        add(s.listings, r.status === 'manual' && r.needs ? `manual:${r.needs}` : r.status, r.n)
        if (['submitted', 'awaiting_email', 'opted_out'].includes(r.status) && r.oldest) s.oldestWaitingAt = Math.min(s.oldestWaitingAt ?? r.oldest, r.oldest)
      }
      return { sites: [...sites.values()].sort((a, b) => (a.siteId < b.siteId ? -1 : 1)) }
    },
    async failedListings(siteId) {
      return db
        .select({ userId: peopleSearchListings.userId, id: peopleSearchListings.id, formClosedAt: peopleSearchListings.formClosedAt })
        .from(peopleSearchListings)
        .where(and(eq(peopleSearchListings.siteId, siteId), eq(peopleSearchListings.status, 'failed'), sql`${peopleSearchListings.approvedAt} is not null`))
    },
    async recordSearchedName(accountId, name) {
      const t = now()
      await db
        .insert(peopleSearchNames)
        .values({ accountId, nameKey: cipher.digest(nameKey(name)), firstAt: t, lastAt: t })
        .onConflictDoUpdate({ target: [peopleSearchNames.accountId, peopleSearchNames.nameKey], set: { lastAt: t } })
    },
    async searchedNames(accountId, since, name) {
      const rows = await db.select({ key: peopleSearchNames.nameKey }).from(peopleSearchNames).where(and(eq(peopleSearchNames.accountId, accountId), gte(peopleSearchNames.lastAt, since)))
      const key = cipher.digest(nameKey(name))
      return { count: rows.length, known: rows.some((r) => r.key === key) }
    },
    async forgetOldNames(before) {
      return (await db.delete(peopleSearchNames).where(lt(peopleSearchNames.lastAt, before)).returning({ k: peopleSearchNames.nameKey })).length
    },
    async saveAttestation(a) {
      // The words can name the person, and the address is where the adult was: both encrypted, like a signature's.
      const row = { profileId: a.profileId, byUserId: a.byUserId, relationship: a.relationship, version: a.version, text: cipher.encrypt(a.text), ip: enc(a.ip), at: a.at }
      await db.insert(dependentAttestations).values(row).onConflictDoUpdate({ target: dependentAttestations.profileId, set: row })
    },
    async getAttestation(profileId) {
      const [row] = await db.select().from(dependentAttestations).where(eq(dependentAttestations.profileId, profileId))
      return row ? { ...row, text: cipher.decrypt(row.text), ip: dec(row.ip) } : null
    },

    async deletePeopleSearch(tx, userId) {
      const n = async (table: typeof peopleSearchScans | typeof peopleSearchAttempts | typeof peopleSearchResults | typeof peopleSearchListings | typeof peopleSearchOptOuts) =>
        (await tx.delete(table).where(eq(table.userId, userId)).returning({ k: table.id })).length
      return {
        peopleSearchScans: await n(peopleSearchScans),
        peopleSearchAttempts: await n(peopleSearchAttempts),
        peopleSearchResults: await n(peopleSearchResults),
        peopleSearchListings: await n(peopleSearchListings),
        peopleSearchOptOuts: await n(peopleSearchOptOuts),
        peopleSearchSightings: (await tx.delete(peopleSearchSightings).where(eq(peopleSearchSightings.userId, userId)).returning({ k: peopleSearchSightings.listingId })).length,
        peopleSearchProfiles: (await tx.delete(peopleSearchProfiles).where(eq(peopleSearchProfiles.userId, userId)).returning({ k: peopleSearchProfiles.userId })).length,
        // The names this account had searched go with the account. Deleting a dependent does not take its entry off
        // the account that vouched for it: otherwise one seat could be used to look up person after person. What stays
        // is a keyed hash of the name, for a year (forgetOldNames).
        peopleSearchNames: (await tx.delete(peopleSearchNames).where(eq(peopleSearchNames.accountId, userId)).returning({ k: peopleSearchNames.nameKey })).length,
        // The statement made for this profile, if it is a dependent.
        dependentAttestations: (await tx.delete(dependentAttestations).where(eq(dependentAttestations.profileId, userId)).returning({ k: dependentAttestations.profileId })).length,
      }
    },
  }
}
