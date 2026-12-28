// Rows the retention job trims (apps/api/src/retention.ts; the periods are in docs/retention.md). Each method only
// finds or changes rows and returns the file keys to delete: the job deletes the files first, then calls `forget…`.

import { and, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm'
import type { Db } from './client.ts'
import type { Cipher } from './crypto.ts'
import { session, verification } from './auth-schema.ts'
import { NAMES_PEOPLE } from './people-search.ts'
import { peopleSearchAttempts, peopleSearchListings, peopleSearchOptOuts, peopleSearchResults, peopleSearchScans } from './schema.ts'

export interface RetentionStore {
  /**
   * Listings the person said are not them, last changed before `before` and not yet emptied. These describe a
   * stranger. `files` are the screenshots of the listing and of any opt-out run for it.
   */
  rejectedListingsToEmpty(before: number, limit?: number): Promise<{ id: string; userId: string; files: string[] }[]>
  /**
   * Empty one rejected listing: its details, its address and its screenshot keys are replaced by nothing, its opt-out
   * runs are deleted. What stays is the row with the keyed hash of the address, so the same listing is recognised in
   * a later scan and the person is not asked about it again.
   */
  emptyRejectedListing(userId: string, id: string): Promise<void>
  /** Results-page screenshots older than `before` (they show everyone with a similar name). Not the picture of a page that is gone: it shows nobody. One row per file: a result and the search that decided it name the same one. */
  resultScreenshotsBefore(before: number, limit?: number): Promise<{ id: string; userId: string; key: string }[]>
  forgetResultScreenshots(ids: string[]): Promise<void>
  /**
   * Empties the title and the line quoted from a page that listed people, in searches older than `before`: they can be
   * about somebody else with the name. With them goes the address, when the browser ended on one person's own page. What a page said when it listed nobody stays, and so does the rest of the record.
   */
  forgetQuotedPeople(before: number): Promise<number>
  /**
   * Scans still `running` that started before `before` and have no job left on `jobQueue` (it crashed for the last
   * time, or was lost). Marked failed, so the report stops showing them as running; returns how many.
   */
  failStaleScans(before: number, jobQueue?: string): Promise<number>
  /** Where one scan stands (`running`, `done`, `failed`), or null when it is gone. */
  scanStatus(userId: string, scanId: string): Promise<string | null>
  /** Expired sign-in sessions and used-up or expired sign-in links (a link's row holds the email address). */
  deleteExpiredAuthRows(): Promise<{ sessions: number; verifications: number }>
}

export const EMPTY_LISTING_DETAILS = { name: '', age: null, locations: [], relatives: [], phones: [], reasons: [] }

export function createRetentionStore(db: Db, cipher: Cipher, now: () => number): RetentionStore {
  return {
    async rejectedListingsToEmpty(before, limit = 500) {
      const rows = await db
        .select({ id: peopleSearchListings.id, userId: peopleSearchListings.userId, screenshotKey: peopleSearchListings.screenshotKey })
        .from(peopleSearchListings)
        .where(and(eq(peopleSearchListings.status, 'rejected'), isNull(peopleSearchListings.scrubbedAt), lt(peopleSearchListings.updatedAt, before)))
        .limit(limit)
      if (!rows.length) return []
      const runs = await db
        .select({ listingId: peopleSearchOptOuts.listingId, key: peopleSearchOptOuts.screenshotKey })
        .from(peopleSearchOptOuts)
        .where(and(inArray(peopleSearchOptOuts.listingId, rows.map((r) => r.id)), isNotNull(peopleSearchOptOuts.screenshotKey)))
      return rows.map((r) => ({
        id: r.id,
        userId: r.userId,
        files: [r.screenshotKey, ...runs.filter((o) => o.listingId === r.id).map((o) => o.key)].filter((k): k is string => !!k),
      }))
    },

    async emptyRejectedListing(userId, id) {
      await db.transaction(async (tx) => {
        // "Not me" already emptied the details and left keyed digests of the stranger's phones and relatives
        // (`notMine`: they keep that person's other listings from being taken for the customer's). Those stay.
        const [row] = await tx.select({ details: peopleSearchListings.details }).from(peopleSearchListings).where(and(eq(peopleSearchListings.userId, userId), eq(peopleSearchListings.id, id)))
        let notMine: unknown
        try {
          notMine = row ? (JSON.parse(cipher.decrypt(row.details)) as { notMine?: unknown }).notMine : undefined
        } catch {
          notMine = undefined
        }
        const emptied = await tx
          .update(peopleSearchListings)
          .set({ details: cipher.encrypt(JSON.stringify({ ...EMPTY_LISTING_DETAILS, ...(notMine ? { notMine } : {}) })), listingUrl: cipher.encrypt(''), screenshotKey: null, taskId: null, scrubbedAt: now() })
          .where(and(eq(peopleSearchListings.userId, userId), eq(peopleSearchListings.id, id), eq(peopleSearchListings.status, 'rejected')))
          .returning({ id: peopleSearchListings.id })
        if (emptied.length) await tx.delete(peopleSearchOptOuts).where(and(eq(peopleSearchOptOuts.userId, userId), eq(peopleSearchOptOuts.listingId, id)))
      })
    },

    async resultScreenshotsBefore(before, limit = 500) {
      const rows = await db.execute<{ id: string; user_id: string; key: string }>(sql`
        select min(id) as id, user_id, screenshot_key as key from (
          select id, user_id, screenshot_key from ${peopleSearchResults} where screenshot_key is not null and at < ${before}
          union all select id, user_id, screenshot_key from ${peopleSearchAttempts} where screenshot_key is not null and at < ${before} and outcome <> 'gone'
        ) old group by user_id, screenshot_key limit ${limit}`)
      return [...rows].map((r) => ({ id: r.id, userId: r.user_id, key: r.key }))
    },

    async forgetResultScreenshots(ids) {
      if (!ids.length) return
      // By file, not by row: whatever names a deleted file stops naming it.
      const [results, attempts] = await Promise.all([
        db.select({ key: peopleSearchResults.screenshotKey }).from(peopleSearchResults).where(inArray(peopleSearchResults.id, ids)),
        db.select({ key: peopleSearchAttempts.screenshotKey }).from(peopleSearchAttempts).where(inArray(peopleSearchAttempts.id, ids)),
      ])
      const keys = [...results, ...attempts].map((r) => r.key).filter((k): k is string => !!k)
      if (!keys.length) return
      await db.update(peopleSearchResults).set({ screenshotKey: null }).where(inArray(peopleSearchResults.screenshotKey, keys))
      await db.update(peopleSearchAttempts).set({ screenshotKey: null }).where(inArray(peopleSearchAttempts.screenshotKey, keys))
    },

    async forgetQuotedPeople(before) {
      const rows = await db
        .update(peopleSearchAttempts)
        .set({ page: null })
        .where(and(inArray(peopleSearchAttempts.outcome, NAMES_PEOPLE), isNotNull(peopleSearchAttempts.page), lt(peopleSearchAttempts.at, before)))
        .returning({ id: peopleSearchAttempts.id })
      return rows.length
    },

    async failStaleScans(before, jobQueue) {
      // A round of the investigator has no job of its own that runs as long as it does: case-work.ts ends it.
      // A scan that still has a job (waiting in line, running, or about to be retried) is not dead.
      const [{ present } = { present: false }] = jobQueue ? await db.execute<{ present: boolean }>(sql`select to_regclass('pgboss.job') is not null as present`) : []
      const noJob = present
        ? sql`not exists (select 1 from pgboss.job j where j.name = ${jobQueue} and j.state in ('created', 'retry', 'active') and j.data->>'scanId' = ${peopleSearchScans.id})`
        : undefined
      const rows = await db
        .update(peopleSearchScans)
        .set({ status: 'failed', finishedAt: now() })
        .where(and(inArray(peopleSearchScans.status, ['queued', 'running']), lt(peopleSearchScans.startedAt, before), isNull(peopleSearchScans.round), noJob))
        .returning({ id: peopleSearchScans.id })
      return rows.length
    },

    async scanStatus(userId, scanId) {
      const [row] = await db.select({ status: peopleSearchScans.status }).from(peopleSearchScans).where(and(eq(peopleSearchScans.userId, userId), eq(peopleSearchScans.id, scanId)))
      return row?.status ?? null
    },

    async deleteExpiredAuthRows() {
      const sessions = await db.delete(session).where(sql`${session.expiresAt} < now()`).returning({ k: session.id })
      const verifications = await db.delete(verification).where(sql`${verification.expiresAt} < now()`).returning({ k: verification.id })
      return { sessions: sessions.length, verifications: verifications.length }
    },
  }
}
