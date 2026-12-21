// Households: rows only, no policy. Who may do what is decided in one place in the API (apps/api/src/tenancy.ts);
// the one exception is `canManageDependent`, the single SQL check that decides whether a login may act on a profile
// other than its own. Seats are checked inside the same transaction that takes the seat (row lock on the household).

import { randomUUID, timingSafeEqual } from 'node:crypto'
import { and, eq, gte, isNull, ne, or, sql, count, gt, inArray } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { Db } from './client.ts'
import type { Cipher } from './crypto.ts'
import { events, householdMembers, households } from './schema.ts'

export type Plan = 'free' | 'sepia' | 'family'
export type Role = 'owner' | 'admin' | 'member'

export interface HouseholdRecord {
  id: string
  name: string
  plan: Plan
  seats: number
  createdBy: string
  createdAt: number
}

export interface MemberRecord {
  profileId: string
  householdId: string
  role: Role
  kind: 'adult' | 'dependent'
  status: 'invited' | 'active'
  relationship: 'child' | 'managed_adult' | null
  inviteEmail: string | null
  inviteExpiresAt: number | null
  invitedBy: string | null
  removedAt: number | null
  createdAt: number
}

export type HouseholdErrorCode = 'already_in_household' | 'seats_full' | 'invalid_invite' | 'invite_expired' | 'no_household'

export class HouseholdError extends Error {
  constructor(readonly code: HouseholdErrorCode) {
    super(code)
  }
}

export interface HouseholdStore {
  /** The household membership of a profile (removed dependents excluded). */
  membershipOf(profileId: string): Promise<MemberRecord | null>
  /** Every dependent of a household, including ones already removed (detached) from it. */
  listDependents(householdId: string): Promise<MemberRecord[]>
  /** A dependent's row in a household, including one already removed (detached) from it: for permanent deletion. */
  dependentIn(householdId: string, profileId: string): Promise<MemberRecord | null>
  /** THE cross-profile check: `profileId` is an active dependent in a household where `userId` is an active owner/admin. */
  canManageDependent(userId: string, profileId: string): Promise<boolean>
  getHousehold(id: string): Promise<HouseholdRecord | null>
  /** Members, pending invites and dependents (removed dependents excluded), oldest first. */
  listMembers(householdId: string): Promise<MemberRecord[]>
  createHousehold(h: { name: string; plan: Plan; seats: number; ownerProfileId: string }): Promise<HouseholdRecord>
  addInvite(i: { householdId: string; email: string; role: Exclude<Role, 'owner'>; tokenHash: string; expiresAt: number; invitedBy: string }): Promise<string>
  addDependent(d: { householdId: string; profileId: string; relationship: 'child' | 'managed_adult'; createdBy: string }): Promise<void>
  /** Turns the pending invite into `profileId`'s active membership. Throws HouseholdError. */
  acceptInvite(tokenHash: string, profileId: string): Promise<string>
  /** Deletes a membership row (adults, pending invites). */
  deleteMember(householdId: string, profileId: string): Promise<boolean>
  /** Detaches a dependent but keeps its row (and all its data) with removed_at set. */
  markDependentRemoved(householdId: string, profileId: string): Promise<boolean>
  deleteHousehold(id: string): Promise<void>
  /** Events of one kind on one profile since a time (rate limits). */
  countEvents(profileId: string, kind: string, since: number): Promise<number>
}

export const newProfileId = () => `prf_${randomUUID().replace(/-/g, '')}`
const newInviteId = () => `inv_${randomUUID().replace(/-/g, '')}`
const newHouseholdId = () => `hh_${randomUUID().replace(/-/g, '')}`

export function createHouseholdStore(db: Db, cipher: Cipher, now: () => number): HouseholdStore {
  const toMember = (r: typeof householdMembers.$inferSelect): MemberRecord => ({
    profileId: r.profileId,
    householdId: r.householdId,
    role: r.role,
    kind: r.kind,
    status: r.status,
    relationship: r.relationship ?? null,
    inviteEmail: r.inviteEmail == null ? null : cipher.decrypt(r.inviteEmail),
    inviteExpiresAt: r.inviteExpiresAt,
    invitedBy: r.invitedBy,
    removedAt: r.removedAt,
    createdAt: r.createdAt,
  })
  const toHousehold = (r: typeof households.$inferSelect): HouseholdRecord => ({ ...r, name: cipher.decrypt(r.name) })

  type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
  /** Lock the household row, then make sure a seat is free. Expired invites and removed dependents hold no seat. */
  async function takeSeat(tx: Tx, householdId: string) {
    const [h] = await tx.select().from(households).where(eq(households.id, householdId)).for('update')
    if (!h) throw new HouseholdError('no_household')
    const [used] = await tx
      .select({ n: count() })
      .from(householdMembers)
      .where(
        and(
          eq(householdMembers.householdId, householdId),
          isNull(householdMembers.removedAt),
          or(ne(householdMembers.status, 'invited'), gt(householdMembers.inviteExpiresAt, now())),
        ),
      )
    if ((used?.n ?? 0) >= h.seats) throw new HouseholdError('seats_full')
  }

  const isUniqueViolation = (err: unknown) => (err as { code?: string })?.code === '23505' || (err as { cause?: { code?: string } })?.cause?.code === '23505'

  return {
    async membershipOf(profileId) {
      const [row] = await db.select().from(householdMembers).where(and(eq(householdMembers.profileId, profileId), isNull(householdMembers.removedAt)))
      return row ? toMember(row) : null
    },

    async listDependents(householdId) {
      const rows = await db
        .select()
        .from(householdMembers)
        .where(and(eq(householdMembers.householdId, householdId), eq(householdMembers.kind, 'dependent')))
        .orderBy(householdMembers.createdAt)
      return rows.map(toMember)
    },

    async dependentIn(householdId, profileId) {
      const [row] = await db
        .select()
        .from(householdMembers)
        .where(and(eq(householdMembers.householdId, householdId), eq(householdMembers.profileId, profileId), eq(householdMembers.kind, 'dependent')))
      return row ? toMember(row) : null
    },

    async canManageDependent(userId, profileId) {
      if (!userId || !profileId || userId === profileId) return false
      const me = alias(householdMembers, 'me')
      const rows = await db
        .select({ one: sql<number>`1` })
        .from(householdMembers)
        .innerJoin(me, eq(me.householdId, householdMembers.householdId))
        .where(
          and(
            eq(householdMembers.profileId, profileId),
            eq(householdMembers.kind, 'dependent'),
            eq(householdMembers.status, 'active'),
            isNull(householdMembers.removedAt),
            eq(me.profileId, userId),
            eq(me.kind, 'adult'),
            eq(me.status, 'active'),
            isNull(me.removedAt),
            inArray(me.role, ['owner', 'admin']),
          ),
        )
        .limit(1)
      return rows.length === 1
    },

    async getHousehold(hid) {
      const [row] = await db.select().from(households).where(eq(households.id, hid))
      return row ? toHousehold(row) : null
    },

    async listMembers(householdId) {
      const rows = await db
        .select()
        .from(householdMembers)
        .where(and(eq(householdMembers.householdId, householdId), isNull(householdMembers.removedAt)))
        .orderBy(householdMembers.createdAt)
      return rows.map(toMember)
    },

    async createHousehold(h) {
      const record = { id: newHouseholdId(), name: cipher.encrypt(h.name), plan: h.plan, seats: h.seats, createdBy: h.ownerProfileId, createdAt: now() }
      try {
        await db.transaction(async (tx) => {
          await tx.insert(households).values(record)
          await tx.insert(householdMembers).values({ profileId: h.ownerProfileId, householdId: record.id, role: 'owner', kind: 'adult', status: 'active', createdAt: record.createdAt })
        })
      } catch (err) {
        if (isUniqueViolation(err)) throw new HouseholdError('already_in_household')
        throw err
      }
      return { ...record, name: h.name }
    },

    async addInvite(i) {
      const profileId = newInviteId()
      await db.transaction(async (tx) => {
        await takeSeat(tx, i.householdId)
        await tx.insert(householdMembers).values({
          profileId,
          householdId: i.householdId,
          role: i.role,
          kind: 'adult',
          status: 'invited',
          inviteEmail: cipher.encrypt(i.email),
          inviteTokenHash: i.tokenHash,
          inviteExpiresAt: i.expiresAt,
          invitedBy: i.invitedBy,
          createdAt: now(),
        })
      })
      return profileId
    },

    async addDependent(d) {
      await db.transaction(async (tx) => {
        await takeSeat(tx, d.householdId)
        await tx.insert(householdMembers).values({
          profileId: d.profileId,
          householdId: d.householdId,
          role: 'member',
          kind: 'dependent',
          status: 'active',
          relationship: d.relationship,
          invitedBy: d.createdBy,
          createdAt: now(),
        })
      })
    },

    async acceptInvite(tokenHash, profileId) {
      try {
        return await db.transaction(async (tx) => {
          const [row] = await tx.select().from(householdMembers).where(eq(householdMembers.inviteTokenHash, tokenHash)).for('update')
          // The lookup is by hash (so timing reveals nothing about the token); compare again in constant time anyway.
          const stored = Buffer.from(row?.inviteTokenHash ?? '', 'utf8')
          const given = Buffer.from(tokenHash, 'utf8')
          if (!row || stored.length !== given.length || !timingSafeEqual(stored, given) || row.status !== 'invited' || row.removedAt != null) throw new HouseholdError('invalid_invite')
          if (row.inviteExpiresAt == null || row.inviteExpiresAt < now()) throw new HouseholdError('invite_expired')
          const [already] = await tx.select({ id: householdMembers.profileId }).from(householdMembers).where(eq(householdMembers.profileId, profileId))
          if (already) throw new HouseholdError('already_in_household')
          await tx
            .update(householdMembers)
            .set({ profileId, status: 'active', inviteEmail: null, inviteTokenHash: null, inviteExpiresAt: null })
            .where(eq(householdMembers.profileId, row.profileId))
          return row.householdId
        })
      } catch (err) {
        if (isUniqueViolation(err)) throw new HouseholdError('already_in_household')
        throw err
      }
    },

    async deleteMember(householdId, profileId) {
      const rows = await db
        .delete(householdMembers)
        .where(and(eq(householdMembers.householdId, householdId), eq(householdMembers.profileId, profileId)))
        .returning({ id: householdMembers.profileId })
      return rows.length > 0
    },

    async markDependentRemoved(householdId, profileId) {
      const rows = await db
        .update(householdMembers)
        .set({ removedAt: now() })
        .where(and(eq(householdMembers.householdId, householdId), eq(householdMembers.profileId, profileId), eq(householdMembers.kind, 'dependent'), isNull(householdMembers.removedAt)))
        .returning({ id: householdMembers.profileId })
      return rows.length > 0
    },

    async deleteHousehold(hid) {
      await db.delete(households).where(eq(households.id, hid))
    },

    async countEvents(profileId, kind, since) {
      const [row] = await db
        .select({ n: count() })
        .from(events)
        .where(and(eq(events.userId, profileId), eq(events.kind, kind), gte(events.at, since)))
      return row?.n ?? 0
    },
  }
}
