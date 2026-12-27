// Access codes and the plans they gave (docs/billing.md "Access codes"). Rows only: what a plan covers and what the
// person is told is decided in apps/api/src/billing.ts and apps/api/src/access-codes.ts.
//
// The code itself is never stored, only a keyed hash of it. Using one is a single transaction with the code's row
// locked, so two people cannot take the last use.

import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm'
import type { PaidPlan } from '@sepia/contracts'
import type { Db } from './client.ts'
import { planFrom } from './billing.ts'
import type { Cipher } from './crypto.ts'
import { accessCodes, accessGrants } from './schema.ts'

export type AccessPlan = PaidPlan

export interface AccessCodeRecord {
  id: string
  label: string | null
  plan: AccessPlan
  /** How many people the plan covers. */
  people: number
  days: number
  maxUses: number
  uses: number
  redeemUntil: number
  disabledAt: number | null
  createdAt: number
}

export interface AccessGrantRecord {
  id: string
  codeId: string
  /** null once the account is deleted. */
  userId: string | null
  plan: AccessPlan
  people: number
  startsAt: number
  expiresAt: number
  revokedAt: number | null
  endedAt: number | null
}

/** `invalid` covers a wrong, used-up, disabled and expired code alike: the caller cannot tell them apart. */
export type RedeemResult = { ok: true; grant: AccessGrantRecord } | { ok: false; why: 'invalid' | 'already_used' }

export interface AccessCodeStore {
  /** Throws `AccessCodeTaken` when the same word is in use. */
  createAccessCode(c: { code: string; label: string | null; plan: AccessPlan; people: number; days: number; maxUses: number; redeemUntil: number }): Promise<AccessCodeRecord>
  /** Newest first, each with how many people have its plan right now. */
  listAccessCodes(): Promise<(AccessCodeRecord & { active: number })[]>
  /** No further use. Plans it already gave go on. Returns false when there is no such code. */
  disableAccessCode(id: string): Promise<boolean>
  /** What a code that can be used right now gives, or null. Changes nothing. */
  peekAccessCode(code: string): Promise<{ plan: AccessPlan; people: number; days: number } | null>
  redeemAccessCode(r: { code: string; userId: string; email: string }): Promise<RedeemResult>
  /** Every plan a code gave this account, oldest first. */
  listAccessGrants(userId: string): Promise<AccessGrantRecord[]>
  /** Plans of a code that still run. */
  liveGrantsOf(codeId: string): Promise<AccessGrantRecord[]>
  /** Ends a plan now. Returns it, or null when it was taken back before. */
  revokeAccessGrant(id: string): Promise<AccessGrantRecord | null>
  /** Plans whose time is up, or that were taken back, and whose end nobody has dealt with yet. */
  grantsToEnd(limit?: number): Promise<AccessGrantRecord[]>
  /** Marks the end as dealt with. False when another run did it first. */
  endAccessGrant(id: string): Promise<boolean>
  /** Uses left behind by deleted accounts, once their code can no longer be used. Returns how many went. */
  forgetSpentUses(): Promise<number>
}

export class AccessCodeTaken extends Error {
  constructor() {
    super('That code exists already. Choose another word.')
    this.name = 'AccessCodeTaken'
  }
}

/** What a person types is read without case, spaces and dashes: "sepia-ab12 cd34" is SEPIAAB12CD34. */
export const normalizeAccessCode = (code: string) => code.normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g, '')

/**
 * The one person behind an address: without case, without a "+tag", and for Gmail without dots, because all of those
 * reach one inbox. Used only inside a keyed hash.
 */
export function samePersonEmail(email: string): string {
  const [local = '', domain = ''] = email.trim().toLowerCase().split(/@(?=[^@]*$)/)
  const host = domain === 'googlemail.com' ? 'gmail.com' : domain
  const bare = local.split('+')[0] || local
  return `${host === 'gmail.com' ? bare.replaceAll('.', '') : bare}@${host}`
}

const newId = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, '')}`

export function createAccessCodeStore(db: Db, cipher: Cipher, now: () => number): AccessCodeStore {
  // Prefixed, so these digests never equal a digest of the same string made for something else.
  const hashOf = (code: string) => cipher.digest(`access-code:${normalizeAccessCode(code)}`)
  // The code's id is part of it: the uses one person made of two codes cannot be linked.
  const personOf = (codeId: string, email: string) => cipher.digest(`access-code-use:${codeId}:${samePersonEmail(email)}`)
  const toCode = ({ codeHash: _h, ...r }: typeof accessCodes.$inferSelect): AccessCodeRecord => ({ ...r, ...planFrom(r) })
  const toGrant = ({ personKey: _p, ...r }: typeof accessGrants.$inferSelect): AccessGrantRecord => ({ ...r, ...planFrom(r) })
  const usable = (c: typeof accessCodes.$inferSelect, at: number) => c.disabledAt === null && c.uses < c.maxUses && at < c.redeemUntil

  return {
    async createAccessCode({ code, ...c }) {
      const rows = await db
        .insert(accessCodes)
        .values({ ...c, id: newId('code'), codeHash: hashOf(code), createdAt: now() })
        .onConflictDoNothing({ target: accessCodes.codeHash })
        .returning()
      if (!rows[0]) throw new AccessCodeTaken()
      return toCode(rows[0])
    },

    async listAccessCodes() {
      const at = now()
      const rows = await db.select().from(accessCodes).orderBy(desc(accessCodes.createdAt), asc(accessCodes.id))
      const live = await db
        .select({ codeId: accessGrants.codeId, n: sql<number>`count(*)::int` })
        .from(accessGrants)
        .where(and(isNotNull(accessGrants.userId), isNull(accessGrants.revokedAt), sql`${accessGrants.expiresAt} > ${at}`))
        .groupBy(accessGrants.codeId)
      const active = new Map(live.map((r) => [r.codeId, r.n]))
      return rows.map((r) => ({ ...toCode(r), active: active.get(r.id) ?? 0 }))
    },

    async disableAccessCode(id) {
      const rows = await db.update(accessCodes).set({ disabledAt: sql`coalesce(${accessCodes.disabledAt}, ${now()})` }).where(eq(accessCodes.id, id)).returning({ id: accessCodes.id })
      return rows.length > 0
    },

    async peekAccessCode(code) {
      const [row] = await db.select().from(accessCodes).where(eq(accessCodes.codeHash, hashOf(code)))
      return row && usable(row, now()) ? { ...planFrom(row), days: row.days } : null
    },

    async redeemAccessCode({ code, userId, email }) {
      return db.transaction(async (tx): Promise<RedeemResult> => {
        const at = now()
        // The lock is what makes the last use go to one person: everyone else waits here and then sees it taken.
        const [row] = await tx.select().from(accessCodes).where(eq(accessCodes.codeHash, hashOf(code))).for('update')
        if (!row) return { ok: false, why: 'invalid' }
        const personKey = personOf(row.id, email)
        const [before] = await tx.select({ id: accessGrants.id }).from(accessGrants).where(and(eq(accessGrants.codeId, row.id), or(eq(accessGrants.personKey, personKey), eq(accessGrants.userId, userId))))
        if (before) return { ok: false, why: 'already_used' }
        if (!usable(row, at)) return { ok: false, why: 'invalid' }
        const [grant] = await tx.insert(accessGrants).values({ id: newId('grant'), codeId: row.id, userId, personKey, plan: row.plan, people: row.people, startsAt: at, expiresAt: at + row.days * 86_400_000 }).returning()
        await tx.update(accessCodes).set({ uses: row.uses + 1 }).where(eq(accessCodes.id, row.id))
        return { ok: true, grant: toGrant(grant!) }
      })
    },

    async listAccessGrants(userId) {
      const rows = await db.select().from(accessGrants).where(eq(accessGrants.userId, userId)).orderBy(asc(accessGrants.startsAt))
      return rows.map(toGrant)
    },

    async liveGrantsOf(codeId) {
      const rows = await db.select().from(accessGrants).where(and(eq(accessGrants.codeId, codeId), isNotNull(accessGrants.userId), isNull(accessGrants.revokedAt), sql`${accessGrants.expiresAt} > ${now()}`))
      return rows.map(toGrant)
    },

    async revokeAccessGrant(id) {
      const rows = await db.update(accessGrants).set({ revokedAt: now() }).where(and(eq(accessGrants.id, id), isNull(accessGrants.revokedAt))).returning()
      return rows[0] ? toGrant(rows[0]) : null
    },

    async grantsToEnd(limit = 500) {
      const rows = await db
        .select()
        .from(accessGrants)
        .where(and(isNotNull(accessGrants.userId), isNull(accessGrants.endedAt), or(isNotNull(accessGrants.revokedAt), lte(accessGrants.expiresAt, now()))))
        .limit(limit)
      return rows.map(toGrant)
    },

    async endAccessGrant(id) {
      const rows = await db.update(accessGrants).set({ endedAt: now() }).where(and(eq(accessGrants.id, id), isNull(accessGrants.endedAt))).returning({ id: accessGrants.id })
      return rows.length > 0
    },

    async forgetSpentUses() {
      const over = db.select({ id: accessCodes.id }).from(accessCodes).where(or(isNotNull(accessCodes.disabledAt), lte(accessCodes.redeemUntil, now())))
      return (await db.delete(accessGrants).where(and(isNull(accessGrants.userId), inArray(accessGrants.codeId, over))).returning({ id: accessGrants.id })).length
    },
  }
}
