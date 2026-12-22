// Waitlist rows (docs/deploy.md "Waitlist"). The address is encrypted with the PII cipher; a keyed digest of the
// normalized address dedupes and deletes without decrypting. No policy here: who may join, rate limits and what the
// response reveals are decided in apps/api/src/waitlist.ts.

import { randomUUID } from 'node:crypto'
import { asc, count, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { Db } from './client.ts'
import type { Cipher } from './crypto.ts'
import { waitlist } from './schema.ts'

export type WaitlistPlan = 'free' | 'sepia' | 'family'

export interface WaitlistRecord {
  id: string
  email: string
  plan: WaitlistPlan | null
  source: string | null
  createdAt: number
  notifiedAt: number | null
  invitedAt: number | null
}

export interface WaitlistCounts {
  total: number
  invited: number
  byPlan: Record<string, number>
  bySource: Record<string, number>
}

export interface WaitlistStore {
  /** Add the address once. `created` is false for an address already on the list (the row is left unchanged). */
  joinWaitlist(entry: { email: string; plan?: WaitlistPlan | null; source?: string | null }): Promise<{ created: boolean }>
  countWaitlist(): Promise<WaitlistCounts>
  /** Oldest first. */
  listWaitlist(opts?: { limit?: number; uninvitedOnly?: boolean }): Promise<WaitlistRecord[]>
  /** Set `invited_at` on the `n` oldest rows not invited yet. Sends nothing. Returns the rows marked. */
  markWaitlistInvited(n: number): Promise<WaitlistRecord[]>
  /** Delete the row for this address, if any. Returns how many rows went (0 or 1). */
  removeFromWaitlist(email: string): Promise<number>
  /** The digest that identifies an address on the list (for deletion inside another transaction). */
  waitlistKey(email: string): string
}

/** Trimmed and lower-cased: "Ann@Example.com " and "ann@example.com" are one person on the list. */
export const normalizeWaitlistEmail = (email: string) => email.trim().toLowerCase()

export function createWaitlistStore(db: Db, cipher: Cipher, now: () => number): WaitlistStore {
  // Prefixed so the digest of an address on the list never equals a mailbox tombstone's digest of the same string.
  const key = (email: string) => cipher.digest(`waitlist:${normalizeWaitlistEmail(email)}`)
  const toRecord = (row: typeof waitlist.$inferSelect): WaitlistRecord => ({
    id: row.id,
    email: cipher.decrypt(row.email),
    plan: row.plan ?? null,
    source: row.source ?? null,
    createdAt: row.createdAt,
    notifiedAt: row.notifiedAt ?? null,
    invitedAt: row.invitedAt ?? null,
  })

  return {
    waitlistKey: key,

    async joinWaitlist(entry) {
      const email = normalizeWaitlistEmail(entry.email)
      const rows = await db
        .insert(waitlist)
        .values({ id: `wl_${randomUUID().replace(/-/g, '')}`, emailHash: key(email), email: cipher.encrypt(email), plan: entry.plan ?? null, source: entry.source ?? null, createdAt: now() })
        .onConflictDoNothing({ target: waitlist.emailHash })
        .returning({ id: waitlist.id })
      return { created: rows.length > 0 }
    },

    async countWaitlist() {
      const [totals] = await db.select({ total: count(), invited: sql<number>`count(${waitlist.invitedAt})::int` }).from(waitlist)
      const plans = await db.select({ k: waitlist.plan, n: count() }).from(waitlist).groupBy(waitlist.plan)
      const sources = await db.select({ k: waitlist.source, n: count() }).from(waitlist).groupBy(waitlist.source)
      const tally = (rows: { k: string | null; n: number }[]) => Object.fromEntries(rows.map((r) => [r.k ?? '(none)', Number(r.n)]))
      return { total: Number(totals?.total ?? 0), invited: Number(totals?.invited ?? 0), byPlan: tally(plans), bySource: tally(sources) }
    },

    async listWaitlist(opts = {}) {
      const q = db.select().from(waitlist).where(opts.uninvitedOnly ? isNull(waitlist.invitedAt) : undefined).orderBy(asc(waitlist.createdAt), asc(waitlist.id))
      const rows = opts.limit ? await q.limit(opts.limit) : await q
      return rows.map(toRecord)
    },

    async markWaitlistInvited(n) {
      if (!(n > 0)) return []
      return db.transaction(async (tx) => {
        const pick = await tx.select({ id: waitlist.id }).from(waitlist).where(isNull(waitlist.invitedAt)).orderBy(asc(waitlist.createdAt), asc(waitlist.id)).limit(Math.floor(n)).for('update', { skipLocked: true })
        if (!pick.length) return []
        const rows = await tx.update(waitlist).set({ invitedAt: now() }).where(inArray(waitlist.id, pick.map((p) => p.id))).returning()
        return rows.sort((a, b) => a.createdAt - b.createdAt).map(toRecord)
      })
    },

    async removeFromWaitlist(email) {
      return (await db.delete(waitlist).where(eq(waitlist.emailHash, key(email))).returning({ k: waitlist.id })).length
    },
  }
}
