// Marketing rows: consent history (append-only proof), suppressions, campaigns and sends. No policy here: who may be
// sent what (segments, billing, gaps between emails) is decided in apps/api/src/marketing*.ts. docs/marketing.md.

import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, sql } from 'drizzle-orm'
import { user } from './auth-schema.ts'
import type { Db } from './client.ts'
import type { Cipher } from './crypto.ts'
import { customers, householdMembers, marketingCampaigns, marketingConsents, marketingSends, marketingSuppressions, peopleSearchListings, peopleSearchScans } from './schema.ts'

export type ConsentSource = 'signup' | 'settings' | 'import' | 'unsubscribe_link' | 'postmark' | 'operator'
export type SuppressionReason = 'hard_bounce' | 'spam_complaint' | 'manual'
export type SendStatus = 'sending' | 'sent' | 'failed'

export interface ConsentRecord {
  id: string
  userId: string
  optedIn: boolean
  source: ConsentSource
  wordingVersion: string | null
  wording: string | null
  ip: string | null
  userAgent: string | null
  note: string | null
  at: number
}

export type ConsentInput = Omit<ConsentRecord, 'id' | 'userId' | 'at'> & { at?: number }

export interface CampaignRecord {
  id: string
  kind: 'campaign' | 'lifecycle'
  subject: string
  segment: string | null
  contentHash: string
  createdAt: number
  lastSentAt: number | null
}

export interface SendRecord {
  campaignId: string
  userId: string
  status: SendStatus
  messageId: string | null
  error: string | null
  at: number
}

/** A login that consented and can be reached: the raw material of every segment. */
export interface MarketingRecipient {
  userId: string
  email: string
  /** When the current opt-in was given. */
  optedInAt: number
}

/** A first people-search audit that finished, with the listings it found. */
export interface FirstAudit {
  userId: string
  scanId: string
  finishedAt: number
  listings: number
}

export interface MarketingStore {
  /** Append one consent record. Never updates an earlier one. */
  addConsent(userId: string, c: ConsentInput): Promise<ConsentRecord>
  /** Every consent record of an account, oldest first. */
  consentHistory(userId: string): Promise<ConsentRecord[]>
  /** The newest record (the current choice), or null: never asked, so opted out. */
  currentConsent(userId: string): Promise<ConsentRecord | null>
  getSuppression(userId: string): Promise<{ reason: SuppressionReason; at: number } | null>
  setSuppression(userId: string, reason: SuppressionReason | null): Promise<void>
  /** The login whose sign-in email is this address (case-insensitive), or null. */
  userIdByEmail(email: string): Promise<string | null>
  /** The login proved it owns its sign-in email (magic link opened, or Google said so). */
  isEmailVerified(userId: string): Promise<boolean>
  /**
   * Logins whose newest consent record says opted in, who are not suppressed, whose email is verified, who have their
   * own customer row and are not a dependent. Deleted accounts have no user row, so they never appear.
   */
  optedInRecipients(): Promise<MarketingRecipient[]>
  /** Create the campaign row on first use; returns it (an existing row is returned unchanged). */
  ensureCampaign(c: Omit<CampaignRecord, 'createdAt' | 'lastSentAt'>): Promise<CampaignRecord>
  getCampaign(id: string): Promise<CampaignRecord | null>
  /**
   * Claim the one send of a campaign to an account. True only for the caller that may send now: no row yet, or an
   * earlier attempt failed. A send already made (or in flight) is never claimed again.
   */
  claimSend(campaignId: string, userId: string): Promise<boolean>
  finishSend(campaignId: string, userId: string, r: { status: 'sent' | 'failed'; messageId?: string | null; error?: string | null }): Promise<void>
  /** Accounts this campaign was sent to (or is being sent to). */
  campaignRecipients(campaignId: string): Promise<Set<string>>
  listSends(campaignId: string): Promise<SendRecord[]>
  /** Every marketing send to this account, oldest first (data export). */
  listSendsForUser(userId: string): Promise<SendRecord[]>
  /** When this account last got (or was being sent) any marketing email. */
  lastSendAt(userId: string): Promise<number | null>
  /** Each profile's first finished people-search scan that finished in [after, before], with its listings. */
  firstAuditsFinishedBetween(after: number, before: number): Promise<FirstAudit[]>
  /** Delete every marketing row of an account (inside deleteProfile's transaction). */
  deleteMarketing(tx: Pick<Db, 'delete'>, userId: string): Promise<Record<string, number>>
}

const newId = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, '')}`

export function createMarketingStore(db: Db, cipher: Cipher, now: () => number): MarketingStore {
  const enc = (v: string | null) => (v == null ? null : cipher.encrypt(v))
  const dec = (v: string | null) => (v == null ? null : cipher.decrypt(v))
  const toConsent = (r: typeof marketingConsents.$inferSelect): ConsentRecord => ({
    id: r.id,
    userId: r.userId,
    optedIn: r.optedIn,
    source: r.source,
    wordingVersion: r.wordingVersion,
    wording: r.wording,
    ip: dec(r.ip),
    userAgent: dec(r.userAgent),
    note: r.note,
    at: r.at,
  })

  return {
    async addConsent(userId, c) {
      // Records of one account get strictly increasing times, so "the newest record" is never a tie.
      const [last] = await db.select({ at: marketingConsents.at }).from(marketingConsents).where(eq(marketingConsents.userId, userId)).orderBy(desc(marketingConsents.at)).limit(1)
      const at = Math.max(c.at ?? now(), (last?.at ?? 0) + 1)
      const [row] = await db
        .insert(marketingConsents)
        .values({
          id: newId('mcs'),
          userId,
          optedIn: c.optedIn,
          source: c.source,
          wordingVersion: c.wordingVersion,
          wording: c.wording,
          ip: enc(c.ip),
          userAgent: enc(c.userAgent),
          note: c.note,
          at,
        })
        .returning()
      return toConsent(row!)
    },

    async consentHistory(userId) {
      const rows = await db.select().from(marketingConsents).where(eq(marketingConsents.userId, userId)).orderBy(asc(marketingConsents.at), asc(marketingConsents.id))
      return rows.map(toConsent)
    },

    async currentConsent(userId) {
      const [row] = await db.select().from(marketingConsents).where(eq(marketingConsents.userId, userId)).orderBy(desc(marketingConsents.at)).limit(1)
      return row ? toConsent(row) : null
    },

    async getSuppression(userId) {
      const [row] = await db.select().from(marketingSuppressions).where(eq(marketingSuppressions.userId, userId))
      return row ? { reason: row.reason, at: row.at } : null
    },

    async setSuppression(userId, reason) {
      if (!reason) {
        await db.delete(marketingSuppressions).where(eq(marketingSuppressions.userId, userId))
        return
      }
      const at = now()
      await db.insert(marketingSuppressions).values({ userId, reason, at }).onConflictDoUpdate({ target: marketingSuppressions.userId, set: { reason, at } })
    },

    async userIdByEmail(email) {
      const [row] = await db.select({ id: user.id }).from(user).where(sql`lower(${user.email}) = ${email.trim().toLowerCase()}`)
      return row?.id ?? null
    },

    async isEmailVerified(userId) {
      const [row] = await db.select({ v: user.emailVerified }).from(user).where(eq(user.id, userId))
      return row?.v === true
    },

    async optedInRecipients() {
      // The newest consent record per login decides; DISTINCT ON keeps one row per user.
      const rows = await db.execute<{ user_id: string; email: string; at: string | number }>(sql`
        SELECT u.id AS user_id, u.email AS email, latest.at AS at
        FROM ${user} u
        JOIN (
          SELECT DISTINCT ON (${marketingConsents.userId}) ${marketingConsents.userId} AS user_id, ${marketingConsents.optedIn} AS opted_in, ${marketingConsents.at} AS at
          FROM ${marketingConsents}
          ORDER BY ${marketingConsents.userId}, ${marketingConsents.at} DESC
        ) latest ON latest.user_id = u.id AND latest.opted_in
        JOIN ${customers} c ON c.user_id = u.id
        WHERE u.email_verified
          AND NOT EXISTS (SELECT 1 FROM ${marketingSuppressions} s WHERE s.user_id = u.id)
          AND NOT EXISTS (SELECT 1 FROM ${householdMembers} m WHERE m.profile_id = u.id AND m.kind = 'dependent')
        ORDER BY u.id
      `)
      return [...rows].map((r) => ({ userId: r.user_id, email: r.email.trim().toLowerCase(), optedInAt: Number(r.at) }))
    },

    async ensureCampaign(c) {
      await db
        .insert(marketingCampaigns)
        .values({ ...c, createdAt: now(), lastSentAt: null })
        .onConflictDoNothing({ target: marketingCampaigns.id })
      const [row] = await db.select().from(marketingCampaigns).where(eq(marketingCampaigns.id, c.id))
      return row!
    },

    async getCampaign(id) {
      const [row] = await db.select().from(marketingCampaigns).where(eq(marketingCampaigns.id, id))
      return row ?? null
    },

    async claimSend(campaignId, userId) {
      const t = now()
      const inserted = await db
        .insert(marketingSends)
        .values({ id: newId('msd'), campaignId, userId, status: 'sending', at: t, updatedAt: t })
        .onConflictDoNothing({ target: [marketingSends.campaignId, marketingSends.userId] })
        .returning({ id: marketingSends.id })
      if (inserted.length) return true
      // A failed attempt may be retried; the status check in the WHERE makes the claim atomic.
      const retried = await db
        .update(marketingSends)
        .set({ status: 'sending', error: null, at: t, updatedAt: t })
        .where(and(eq(marketingSends.campaignId, campaignId), eq(marketingSends.userId, userId), eq(marketingSends.status, 'failed')))
        .returning({ id: marketingSends.id })
      return retried.length > 0
    },

    async finishSend(campaignId, userId, r) {
      const t = now()
      await db
        .update(marketingSends)
        .set({ status: r.status, messageId: r.messageId ?? null, error: r.error ? r.error.slice(0, 500) : null, updatedAt: t })
        .where(and(eq(marketingSends.campaignId, campaignId), eq(marketingSends.userId, userId)))
      if (r.status === 'sent') await db.update(marketingCampaigns).set({ lastSentAt: t }).where(eq(marketingCampaigns.id, campaignId))
    },

    async campaignRecipients(campaignId) {
      const rows = await db
        .select({ userId: marketingSends.userId })
        .from(marketingSends)
        .where(and(eq(marketingSends.campaignId, campaignId), sql`${marketingSends.status} <> 'failed'`))
      return new Set(rows.map((r) => r.userId))
    },

    async listSends(campaignId) {
      const rows = await db.select().from(marketingSends).where(eq(marketingSends.campaignId, campaignId)).orderBy(asc(marketingSends.at))
      return rows.map((r) => ({ campaignId: r.campaignId, userId: r.userId, status: r.status, messageId: r.messageId, error: r.error, at: r.at }))
    },

    async listSendsForUser(userId) {
      const rows = await db.select().from(marketingSends).where(eq(marketingSends.userId, userId)).orderBy(asc(marketingSends.at))
      return rows.map((r) => ({ campaignId: r.campaignId, userId: r.userId, status: r.status, messageId: r.messageId, error: r.error, at: r.at }))
    },

    async lastSendAt(userId) {
      const [row] = await db
        .select({ at: sql<string | null>`max(${marketingSends.at})` })
        .from(marketingSends)
        .where(and(eq(marketingSends.userId, userId), sql`${marketingSends.status} <> 'failed'`))
      return row?.at == null ? null : Number(row.at)
    },

    async firstAuditsFinishedBetween(after, before) {
      const rows = await db.execute<{ user_id: string; scan_id: string; finished_at: string | number; listings: string | number }>(sql`
        SELECT first.user_id, first.id AS scan_id, first.finished_at,
          (SELECT count(*) FROM ${peopleSearchListings} l WHERE l.user_id = first.user_id AND l.first_seen_at <= first.finished_at) AS listings
        FROM (
          SELECT DISTINCT ON (${peopleSearchScans.userId}) ${peopleSearchScans.userId} AS user_id, ${peopleSearchScans.id} AS id, ${peopleSearchScans.finishedAt} AS finished_at
          FROM ${peopleSearchScans}
          WHERE ${peopleSearchScans.status} = 'done' AND ${peopleSearchScans.finishedAt} IS NOT NULL
          ORDER BY ${peopleSearchScans.userId}, ${peopleSearchScans.finishedAt} ASC
        ) first
        WHERE first.finished_at >= ${after} AND first.finished_at <= ${before}
      `)
      return [...rows].map((r) => ({ userId: r.user_id, scanId: r.scan_id, finishedAt: Number(r.finished_at), listings: Number(r.listings) }))
    },

    async deleteMarketing(tx, userId) {
      return {
        marketingConsents: (await tx.delete(marketingConsents).where(eq(marketingConsents.userId, userId)).returning({ k: marketingConsents.id })).length,
        marketingSends: (await tx.delete(marketingSends).where(eq(marketingSends.userId, userId)).returning({ k: marketingSends.id })).length,
        marketingSuppressions: (await tx.delete(marketingSuppressions).where(eq(marketingSuppressions.userId, userId)).returning({ k: marketingSuppressions.userId })).length,
      }
    },
  }
}
