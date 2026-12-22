// People-search rows: scans, per-site results, listings (kept across scans), opt-out evidence, hints and the operator's
// mode override. Rows only, no policy: matching is @sepia/core, the flow is apps/api/src/people-search.ts and the
// agent's tools. Every query filters by the profile id. PII is encrypted; listing URLs are found by an HMAC.

import { randomUUID } from 'node:crypto'
import { and, desc, eq, inArray, notInArray, sql } from 'drizzle-orm'
import type { FillResult, ListingNeeds, ListingStatus, MatchVerdict, PeopleSearchMode, ScanTrigger, SearchHintsInput } from '@sepia/contracts'
import type { Db } from './client.ts'
import type { Cipher } from './crypto.ts'
import { brokerStats, peopleSearchListings, peopleSearchOptOuts, peopleSearchProfiles, peopleSearchResults, peopleSearchScans } from './schema.ts'

/** Extra fields a status change may carry. */
export interface ListingStatusExtra {
  attempts?: number
  retryAt?: number | null
  needs?: ListingNeeds | null
}

export interface ScanRecord {
  id: string
  trigger: ScanTrigger
  mode: PeopleSearchMode
  status: 'queued' | 'running' | 'done' | 'failed'
  sitesTotal: number
  sitesSearched: number
  startedAt: number
  finishedAt: number | null
}

export interface SiteResultRecord {
  id: string
  scanId: string
  siteId: string
  outcome: string
  candidates: number
  notes: string
  finalUrl: string | null
  screenshotKey: string | null
  at: number
}

export interface ListingDetails {
  name: string
  age: number | null
  locations: string[]
  relatives: string[]
  phones: string[]
  reasons: string[]
}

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
  at: number
}

export type SearchHints = SearchHintsInput

export interface PeopleSearchStore {
  // the agent's surface (PeopleSearchAgentStore in @sepia/agent)
  peopleSearchMode(userId: string): Promise<PeopleSearchMode>
  listListings(userId: string, statuses?: readonly ListingStatus[]): Promise<ListingRecord[]>
  getListing(userId: string, id: string): Promise<ListingRecord | null>
  setListingStatus(userId: string, id: string, status: ListingStatus, extra?: ListingStatusExtra): Promise<void>
  addOptOutRun(userId: string, listingId: string, run: { kind: 'opt_out' | 'verify'; result: FillResult; dryRun: boolean }): Promise<string>
  setListingTask(userId: string, id: string, taskId: string | null): Promise<void>
  /** broker_stats for a site (key `ps:<siteId>`): how searches and opt-outs fare, and the model that last succeeded. */
  recordSiteStat(siteId: string, outcome: FillResult['outcome'] | 'searched' | 'search_failed', model: string): Promise<void>
  // API
  getSearchHints(userId: string): Promise<SearchHints>
  saveSearchHints(userId: string, hints: SearchHints): Promise<void>
  getModeOverride(userId: string): Promise<PeopleSearchMode | null>
  /** Operator only (scripts/people-search-mode.ts): never exposed through the API. */
  setModeOverride(userId: string, mode: PeopleSearchMode | null): Promise<void>
  createScan(userId: string, s: { trigger: ScanRecord['trigger']; mode: PeopleSearchMode; sitesTotal: number }): Promise<string>
  updateScan(userId: string, id: string, patch: Partial<Pick<ScanRecord, 'status' | 'sitesSearched' | 'startedAt' | 'finishedAt'>>): Promise<void>
  latestScan(userId: string): Promise<ScanRecord | null>
  /** Start of the newest scan that searched every site (manual or scheduled, not a retry). */
  latestFullScanAt(userId: string): Promise<number | null>
  /** Retry scans queued since a time (the retries a full scan has had). */
  retryScansSince(userId: string, since: number): Promise<number>
  addSiteResult(userId: string, scanId: string, siteId: string, r: { outcome: string; candidates: number; notes: string; finalUrl: string | null; screenshot: string | null }): Promise<string>
  /** The newest result per site. */
  latestSiteResults(userId: string): Promise<SiteResultRecord[]>
  /** When each site was last really searched for this profile. Results with one of `notSearched` outcomes do not count. */
  lastSearchedAt(userId: string, notSearched: readonly string[]): Promise<Map<string, number>>
  /** Insert or refresh a listing (by profile, site and URL). Returns the record and what it was before. */
  upsertListing(
    userId: string,
    l: { siteId: string; listingUrl: string; verdict: Exclude<MatchVerdict, 'no'>; details: ListingDetails; screenshot: string | null; scanId: string; now: number },
  ): Promise<{ listing: ListingRecord; created: boolean; previous: ListingStatus | null }>
  approveListing(userId: string, id: string, approved: boolean): Promise<void>
  findListingByTask(userId: string, taskId: string): Promise<ListingRecord | null>
  listOptOutRuns(userId: string, listingId?: string): Promise<OptOutRecord[]>
  /** Profiles with at least one finished scan (the monthly re-scan wakes these). */
  profilesWithScans(): Promise<string[]>
  /** Delete every people-search row of a profile (files go with screenshots/<id>/). Returns counts. */
  deletePeopleSearch(tx: Pick<Db, 'delete'>, userId: string): Promise<Record<string, number>>
}

const id = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, '')}`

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
  files: { put(key: string, data: Uint8Array): Promise<string | null> },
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
      verdict: row.verdict,
      status: row.status as ListingStatus,
      approved: row.approvedAt != null,
      approvedAt: row.approvedAt,
      taskId: row.taskId,
      attempts: row.attempts,
      retryAt: row.retryAt,
      needs: row.needs as ListingNeeds | null,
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
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
  })

  async function getModeOverride(userId: string) {
    const [row] = await db.select({ mode: peopleSearchProfiles.mode }).from(peopleSearchProfiles).where(eq(peopleSearchProfiles.userId, userId))
    return row?.mode ?? null
  }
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
      await db
        .insert(peopleSearchProfiles)
        .values({ userId, hints: value, updatedAt: now() })
        .onConflictDoUpdate({ target: peopleSearchProfiles.userId, set: { hints: value, updatedAt: now() } })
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
      await db.update(peopleSearchListings).set(set).where(and(eq(peopleSearchListings.userId, userId), eq(peopleSearchListings.id, lid)))
    },
    async recordSiteStat(siteId, outcome, model) {
      const t = now()
      const inc = {
        formSubmitted: outcome === 'submitted' ? 1 : 0,
        formFailed: outcome !== 'submitted' && outcome !== 'searched' && outcome !== 'captcha_failed' ? 1 : 0,
        captchaFailed: outcome === 'captcha_failed' ? 1 : 0,
      }
      const best = outcome === 'submitted' || outcome === 'searched' ? model : null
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
      await db
        .update(peopleSearchListings)
        .set({ approvedAt: approved ? now() : null, updatedAt: now() })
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
      const listingId = existing?.id ?? id('lst')
      const screenshotKey = (await shot(userId, `${listingId}-${l.now}`, l.screenshot)) ?? existing?.screenshotKey ?? null
      const details = encJson(l.details)
      if (existing) {
        await db
          .update(peopleSearchListings)
          .set({ details, verdict: l.verdict, screenshotKey, lastScanId: l.scanId, lastSeenAt: l.now, updatedAt: l.now })
          .where(and(eq(peopleSearchListings.userId, userId), eq(peopleSearchListings.id, existing.id)))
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
      return { listing: (await getListing(userId, listingId))!, created: true, previous: null }
    },

    async createScan(userId, s) {
      await alive(userId)
      const scanId = id('scan')
      await db.insert(peopleSearchScans).values({ id: scanId, userId, trigger: s.trigger, mode: s.mode, status: 'queued', sitesTotal: s.sitesTotal, startedAt: now() })
      return scanId
    },
    async updateScan(userId, scanId, patch) {
      if (!Object.keys(patch).length) return
      await db.update(peopleSearchScans).set(patch).where(and(eq(peopleSearchScans.userId, userId), eq(peopleSearchScans.id, scanId)))
    },
    async latestScan(userId) {
      const [row] = await db.select().from(peopleSearchScans).where(eq(peopleSearchScans.userId, userId)).orderBy(desc(peopleSearchScans.startedAt)).limit(1)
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
    async addSiteResult(userId, scanId, siteId, r) {
      await alive(userId)
      const rid = id('psr')
      const screenshotKey = await shot(userId, rid, r.screenshot)
      await db.insert(peopleSearchResults).values({ id: rid, userId, scanId, siteId, outcome: r.outcome, candidates: r.candidates, notes: cipher.encrypt(r.notes), finalUrl: enc(r.finalUrl), screenshotKey, at: now() })
      return rid
    },
    async latestSiteResults(userId) {
      const rows = await db
        .selectDistinctOn([peopleSearchResults.siteId])
        .from(peopleSearchResults)
        .where(eq(peopleSearchResults.userId, userId))
        .orderBy(peopleSearchResults.siteId, desc(peopleSearchResults.at))
      return rows.map((r) => ({ id: r.id, scanId: r.scanId, siteId: r.siteId, outcome: r.outcome, candidates: r.candidates, notes: cipher.decrypt(r.notes), finalUrl: dec(r.finalUrl), screenshotKey: r.screenshotKey, at: r.at }))
    },
    async lastSearchedAt(userId, notSearched) {
      const rows = await db
        .select({ siteId: peopleSearchResults.siteId, at: sql<string>`max(${peopleSearchResults.at})` })
        .from(peopleSearchResults)
        .where(and(eq(peopleSearchResults.userId, userId), notInArray(peopleSearchResults.outcome, [...notSearched])))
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
        at: now(),
      })
      return rid
    },
    async listOptOutRuns(userId, listingId) {
      const where = listingId ? and(eq(peopleSearchOptOuts.userId, userId), eq(peopleSearchOptOuts.listingId, listingId)) : eq(peopleSearchOptOuts.userId, userId)
      const rows = await db.select().from(peopleSearchOptOuts).where(where).orderBy(peopleSearchOptOuts.at)
      return rows.map((r) => ({ id: r.id, listingId: r.listingId, kind: r.kind, outcome: r.outcome as FillResult['outcome'], dryRun: r.dryRun, model: r.model, notes: cipher.decrypt(r.notes), finalUrl: dec(r.finalUrl), screenshotKey: r.screenshotKey, at: r.at }))
    },

    async profilesWithScans() {
      const rows = await db.selectDistinct({ userId: peopleSearchScans.userId }).from(peopleSearchScans).where(sql`${peopleSearchScans.status} not in ('queued', 'running')`)
      return rows.map((r) => r.userId)
    },

    async deletePeopleSearch(tx, userId) {
      const n = async (table: typeof peopleSearchScans | typeof peopleSearchResults | typeof peopleSearchListings | typeof peopleSearchOptOuts) =>
        (await tx.delete(table).where(eq(table.userId, userId)).returning({ k: table.id })).length
      return {
        peopleSearchScans: await n(peopleSearchScans),
        peopleSearchResults: await n(peopleSearchResults),
        peopleSearchListings: await n(peopleSearchListings),
        peopleSearchOptOuts: await n(peopleSearchOptOuts),
        peopleSearchProfiles: (await tx.delete(peopleSearchProfiles).where(eq(peopleSearchProfiles.userId, userId)).returning({ k: peopleSearchProfiles.userId })).length,
      }
    },
  }
}
