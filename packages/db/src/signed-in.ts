// Rows behind the signed-in app's own places: how far a login has read, which suggestions were put away, and one scan as it was
// that day. Rows only; what they mean is decided in apps/api/src/{news,asks,searches,stories}.ts.

import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm'
import type { Db } from './client.ts'
import type { Cipher } from './crypto.ts'
import { toAttempt, type AttemptRecord, type SiteQuery, type SiteResultRecord } from './people-search.ts'
import { askDismissals, customers, events, newsReads, peopleSearchAttempts, peopleSearchResults, peopleSearchSightings, tasks } from './schema.ts'

export interface Sighting {
  scanId: string
  listingId: string
  siteId: string
  /** What it was judged to be when that scan read it. */
  verdict: 'match' | 'possible'
  at: number
}

export interface OwnEvent {
  id: string
  at: number
  actor: string
  kind: string
  ref: string | null
  data: Record<string, unknown>
}

export interface SignedInStore {
  /** Null: this login never read the news of this profile. */
  newsReadTo(login: string, profileId: string): Promise<number | null>
  /** Moves forward only: a second, older page left open cannot make things new again. */
  readNews(login: string, profileId: string, upTo: number): Promise<void>
  /** Suggestions put away and still away. */
  dismissedAsks(profileId: string): Promise<{ key: string; until: number | null; at: number }[]>
  dismissAsk(profileId: string, key: string, until: number | null): Promise<void>
  /** Brings one back (undo). */
  recallAsk(profileId: string, key: string): Promise<void>
  /** A detail as part of a key: keyed and one-way, and different for two people. */
  askDigest(profileId: string, detail: string): string
  /** Which listings each scan showed. Without listings that were deleted or said to be somebody else's. */
  sightings(profileId: string): Promise<Sighting[]>
  /** How each site of one scan, or of all, ended. */
  scanResults(profileId: string, scanId?: string): Promise<SiteResultRecord[]>
  /** The searches of one scan in the order they ran, or every look at one listing's own page. */
  attemptsOf(profileId: string, of: { scanId: string } | { listingId: string }): Promise<AttemptRecord[]>
  /** Every search with a name in it: which site was asked for which name and place. */
  searchesAsked(profileId: string): Promise<{ siteId: string; name: string; place: string | null; label: string; sent: boolean | null; at: number }[]>
  /** Events of some kinds with their detail, oldest first. */
  eventsOf(profileId: string, kinds: readonly string[]): Promise<OwnEvent[]>
  /** When each card was answered or closed. */
  taskTimes(profileId: string): Promise<Map<string, number | null>>
  /** How much is kept as proof. Pictures: files that still exist, each once. */
  keptCounts(profileId: string): Promise<{ letters: number; replies: number; forms: number; pictures: number; searches: number }>
  /** Part of profile deletion (same transaction): the login's own rows, and what others read about this profile. */
  deleteSignedIn(tx: Pick<Db, 'delete'>, userId: string): Promise<Record<string, number>>
  /** For the export. */
  newsReadsOf(login: string): Promise<{ profileId: string; readTo: number }[]>
}

export function createSignedInStore(db: Db, cipher: Cipher, now: () => number): SignedInStore {
  const dec = (v: string | null) => (v == null ? null : cipher.decrypt(v))
  const open = (stored: unknown): Record<string, unknown> => ((typeof stored === 'string' ? JSON.parse(cipher.decrypt(stored)) : stored) ?? {}) as Record<string, unknown>
  /** Nothing new is written for a profile that is gone or on its way out. */
  const alive = async (profileId: string) => {
    const [c] = await db.select({ status: customers.status }).from(customers).where(eq(customers.userId, profileId))
    return !!c && c.status !== 'deleting'
  }

  return {
    async newsReadTo(login, profileId) {
      const [r] = await db.select({ at: newsReads.readTo }).from(newsReads).where(and(eq(newsReads.userId, login), eq(newsReads.profileId, profileId)))
      return r?.at ?? null
    },
    async readNews(login, profileId, upTo) {
      if (!(await alive(login)) || !(await alive(profileId))) return
      await db
        .insert(newsReads)
        .values({ userId: login, profileId, readTo: upTo })
        .onConflictDoUpdate({ target: [newsReads.userId, newsReads.profileId], set: { readTo: sql`greatest(${newsReads.readTo}, ${upTo})` } })
    },
    async newsReadsOf(login) {
      return db.select({ profileId: newsReads.profileId, readTo: newsReads.readTo }).from(newsReads).where(eq(newsReads.userId, login))
    },

    async dismissedAsks(profileId) {
      return db.select({ key: askDismissals.key, until: askDismissals.until, at: askDismissals.at }).from(askDismissals).where(and(eq(askDismissals.userId, profileId), or(isNull(askDismissals.until), gt(askDismissals.until, now()))))
    },
    async dismissAsk(profileId, key, until) {
      if (!(await alive(profileId))) return
      const at = now()
      // One that is over is of no use to anybody: the next one put away takes it along.
      await db.delete(askDismissals).where(and(eq(askDismissals.userId, profileId), sql`${askDismissals.until} <= ${at}`))
      await db.insert(askDismissals).values({ userId: profileId, key, until, at }).onConflictDoUpdate({ target: [askDismissals.userId, askDismissals.key], set: { until, at } })
    },
    async recallAsk(profileId, key) {
      await db.delete(askDismissals).where(and(eq(askDismissals.userId, profileId), eq(askDismissals.key, key)))
    },
    askDigest: (profileId, detail) => cipher.digest(`ask|${profileId}|${detail.trim().toLowerCase()}`).slice(0, 24),

    async sightings(profileId) {
      const t = peopleSearchSightings
      return db.select({ scanId: t.scanId, listingId: t.listingId, siteId: t.siteId, verdict: t.verdict, at: t.at }).from(t).where(eq(t.userId, profileId)).orderBy(asc(t.at))
    },
    async scanResults(profileId, scanId) {
      const t = peopleSearchResults
      const rows = await db.select().from(t).where(and(eq(t.userId, profileId), scanId ? eq(t.scanId, scanId) : undefined)).orderBy(asc(t.at))
      return rows.map((r) => ({ id: r.id, scanId: r.scanId, siteId: r.siteId, outcome: r.outcome, candidates: r.candidates, notes: cipher.decrypt(r.notes), finalUrl: dec(r.finalUrl), reason: r.reason, why: r.why, queries: r.queries ? (JSON.parse(cipher.decrypt(r.queries)) as SiteQuery[]) : [], screenshotKey: r.screenshotKey, at: r.at }))
    },
    async attemptsOf(profileId, of) {
      const t = peopleSearchAttempts
      const rows = await db.select().from(t).where(and(eq(t.userId, profileId), 'scanId' in of ? and(eq(t.scanId, of.scanId), isNull(t.listingId)) : eq(t.listingId, of.listingId))).orderBy(asc(t.seq))
      return rows.map((r) => toAttempt(r, cipher))
    },
    async searchesAsked(profileId) {
      const t = peopleSearchAttempts
      const rows = await db.select().from(t).where(and(eq(t.userId, profileId), isNull(t.listingId))).orderBy(asc(t.seq))
      return rows.map((r) => toAttempt(r, cipher)).map((a) => ({ siteId: a.siteId, name: a.searchedName, place: a.searchedPlace, label: a.label, sent: a.nameSent ?? null, at: a.at }))
    },
    async eventsOf(profileId, kinds) {
      const rows = await db.select().from(events).where(and(eq(events.userId, profileId), inArray(events.kind, [...kinds]))).orderBy(asc(events.at), asc(events.id))
      return rows.map((r) => ({ id: r.id, at: r.at, actor: r.actor, kind: r.kind, ref: r.ref, data: open(r.data) }))
    },
    async taskTimes(profileId) {
      const rows = await db.select({ id: tasks.id, at: tasks.resolvedAt }).from(tasks).where(and(eq(tasks.userId, profileId), isNotNull(tasks.resolvedAt))).orderBy(desc(tasks.resolvedAt))
      return new Map(rows.map((r) => [r.id, r.at]))
    },

    async keptCounts(profileId) {
      const [r] = await db.execute<Record<'letters' | 'replies' | 'forms' | 'pictures' | 'searches', string>>(sql`select
        (select count(*) from messages where user_id = ${profileId} and direction = 'out') as letters,
        (select count(*) from messages where user_id = ${profileId} and direction = 'in') as replies,
        (select count(*) from form_runs where user_id = ${profileId}) + (select count(*) from people_search_opt_outs where user_id = ${profileId} and not dry_run) as forms,
        (select count(*) from people_search_scans where user_id = ${profileId}) as searches,
        (select count(*) from (
          select screenshot_key as k from form_runs where user_id = ${profileId}
          union select screenshot_key from people_search_opt_outs where user_id = ${profileId}
          union select screenshot_key from people_search_listings where user_id = ${profileId}
          union select screenshot_key from people_search_results where user_id = ${profileId}
          union select screenshot_key from people_search_attempts where user_id = ${profileId}
        ) p where k is not null) as pictures`)
      return { letters: Number(r!.letters), replies: Number(r!.replies), forms: Number(r!.forms), pictures: Number(r!.pictures), searches: Number(r!.searches) }
    },

    async deleteSignedIn(tx, userId) {
      return {
        newsReads: (await tx.delete(newsReads).where(or(eq(newsReads.userId, userId), eq(newsReads.profileId, userId))).returning({ k: newsReads.profileId })).length,
        askDismissals: (await tx.delete(askDismissals).where(eq(askDismissals.userId, userId)).returning({ k: askDismissals.key })).length,
      }
    },
  }
}
