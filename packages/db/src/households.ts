// Households: rows only, no policy. Who may do what is decided in one place in the API (apps/api/src/tenancy.ts);
// the one exception is `canManageDependent`, the single SQL check that decides whether a login may act on a profile
// other than its own. Seats are checked inside the same transaction that takes the seat (row lock on the household).

import { randomUUID, timingSafeEqual } from 'node:crypto'
import { and, eq, gte, isNull, ne, or, sql, count, gt, inArray } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { Db } from './client.ts'
import type { Cipher } from './crypto.ts'
import { planFrom, type EntitlementPlan } from './billing.ts'
import { events, householdMembers, households, peopleSearchOptOuts, requests, seatLog, spend } from './schema.ts'

export type Plan = EntitlementPlan
export type Role = 'owner' | 'admin' | 'member'

export interface HouseholdRecord {
  id: string
  name: string
  plan: Plan
  /** How many people the owner's plan covers. */
  seats: number
  /** The bigger number it covered until `seatsBeforeAt`, if the plan was made smaller. */
  seatsBefore: number | null
  seatsBeforeAt: number | null
  /** When the plan was last made smaller, an end included. null: never. */
  seatsSmallerAt: number | null
  createdBy: string
  createdAt: number
}

/** The owner of a household whose plan covers several people, with the plan's size: who shares a limit on AI work. */
export interface SharedPayer {
  payerId: string
  people: number
  peopleBefore: number | null
  beforeAt: number | null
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

export type HouseholdErrorCode = 'already_in_household' | 'seats_full' | 'seat_year_limit' | 'seat_month_limit' | 'invalid_invite' | 'invite_expired' | 'no_household'

/**
 * A household covers its seats plus this many replacements in any 12 months, counted from `seat_log`, not from who is
 * in it today. Without it one plan could serve an unlimited number of people in turn: add someone, let their letters
 * go out or their scan run, remove them, add the next. The same holds for people who wait for a place after the plan was
 * made smaller: somebody who moves up into one is a replacement too (`placesGiven`, apps/api/src/billing.ts `coveredOf`).
 */
export const SEAT_REPLACEMENTS = 1
const SEAT_YEAR_MS = 365 * 86_400_000
/**
 * Whatever was or was not done for them, a payer may add no more than seats plus SEAT_REPLACEMENTS other people in
 * this long. Someone removed before any work does not use up the year's replacement (a mistake is free), so without
 * this limit adding and removing people in a loop would be free too, and work already started for a removed person
 * (a scan that is running) is not counted yet at the moment they leave.
 */
export const SEAT_ADD_WINDOW_MS = 30 * 86_400_000

type Reader = Pick<Db, 'select'>

/**
 * Has the plan done anything for this person? A letter sent, a real opt-out, or any money spent on a model for them
 * (a scan is neither a letter nor an opt-out, and it is work all the same). Ask before their rows go.
 */
export async function seatWorked(tx: Reader, profileId: string): Promise<boolean> {
  const [letter] = await tx.select({ k: requests.ref }).from(requests).where(and(eq(requests.userId, profileId), sql`${requests.sentAt} is not null`)).limit(1)
  if (letter) return true
  const [optOut] = await tx.select({ k: peopleSearchOptOuts.id }).from(peopleSearchOptOuts).where(and(eq(peopleSearchOptOuts.userId, profileId), eq(peopleSearchOptOuts.dryRun, false))).limit(1)
  if (optOut) return true
  const [spent] = await tx.select({ k: spend.id }).from(spend).where(eq(spend.userId, profileId)).limit(1)
  return !!spent
}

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
  /**
   * Who was given a place since the household's plan was last made smaller: which of these profiles, and how many people who
   * left within a year (with work done for them). null: it never was, so everybody in it has a place.
   */
  placesGiven(householdId: string, profileIds: readonly string[]): Promise<{ given: string[]; gone: number } | null>
  /** Record that these members have a place now. */
  givePlaces(householdId: string, members: readonly { profileId: string; createdAt: number }[]): Promise<void>
  /** The owners whose plan covers more than one person, oldest household first (operator reports). */
  sharedPayers(): Promise<SharedPayer[]>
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
  const toHousehold = (r: typeof households.$inferSelect): HouseholdRecord => ({ ...r, plan: planFrom(r).plan, name: cipher.decrypt(r.name) })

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
    return h.seats
  }

  /** The key the seat record is kept under: the payer (the owner), so leaving and starting a new household changes nothing. */
  async function payerKey(tx: Tx | Db, householdId: string): Promise<string | null> {
    const [owner] = await tx.select({ id: householdMembers.profileId }).from(householdMembers).where(and(eq(householdMembers.householdId, householdId), eq(householdMembers.role, 'owner')))
    return owner ? cipher.digest(owner.id) : null
  }

  /** A seat that is open again (someone who left and came back) is the same person: one row, no end date. */
  const openSeat = (tx: Tx, ownerKey: string, personKey: string, startedAt: number) =>
    tx.insert(seatLog).values({ ownerKey, personKey, startedAt, endedAt: null }).onConflictDoUpdate({ target: [seatLog.ownerKey, seatLog.personKey], set: { endedAt: null, worked: true } })

  /**
   * Record that the plan now covers `profileId`, or refuse: seats plus SEAT_REPLACEMENTS different people in any 12
   * months (someone who left before anything was done for them is not one of them), and never more than that many
   * other people added in SEAT_ADD_WINDOW_MS, whatever was done. Call with the household row locked. Members from
   * before the record existed are written to it first.
   */
  async function logSeat(tx: Tx, householdId: string, seats: number, profileId: string) {
    const ownerKey = await payerKey(tx, householdId)
    if (!ownerKey) return
    const open = (personKey: string, startedAt: number) => openSeat(tx, ownerKey, personKey, startedAt)
    const current = await tx
      .select({ id: householdMembers.profileId, at: householdMembers.createdAt })
      .from(householdMembers)
      .where(and(eq(householdMembers.householdId, householdId), eq(householdMembers.status, 'active'), isNull(householdMembers.removedAt)))
    for (const m of current) await open(cipher.digest(m.id), m.at)
    const personKey = cipher.digest(profileId)
    const others = and(eq(seatLog.ownerKey, ownerKey), ne(seatLog.personKey, personKey))
    const [year] = await tx
      .select({ n: count() })
      .from(seatLog)
      .where(and(others, or(isNull(seatLog.endedAt), and(seatLog.worked, gt(seatLog.endedAt, now() - SEAT_YEAR_MS)))))
    if ((year?.n ?? 0) >= seats + SEAT_REPLACEMENTS) throw new HouseholdError('seat_year_limit')
    // The payer's own row is not an addition.
    const [added] = await tx
      .select({ n: count() })
      .from(seatLog)
      .where(and(others, ne(seatLog.personKey, ownerKey), gt(seatLog.startedAt, now() - SEAT_ADD_WINDOW_MS)))
    if ((added?.n ?? 0) >= seats + SEAT_REPLACEMENTS) throw new HouseholdError('seat_month_limit')
    await open(personKey, now())
  }

  /**
   * Someone leaves: their seat ends, and stops counting a year from now. If nothing was done or spent for them (no
   * letter, no form, no opt-out, no model call) the year's count leaves them out at once: a mistake costs no
   * replacement. The row is kept either way, for the limit on how many people may be added in a month.
   */
  async function endSeat(tx: Tx | Db, householdId: string, profileId: string) {
    const ownerKey = await payerKey(tx, householdId)
    if (!ownerKey) return
    await tx
      .update(seatLog)
      .set({ endedAt: now(), worked: await seatWorked(tx, profileId) })
      .where(and(eq(seatLog.ownerKey, ownerKey), eq(seatLog.personKey, cipher.digest(profileId)), isNull(seatLog.endedAt)))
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
      const record = { id: newHouseholdId(), name: cipher.encrypt(h.name), plan: h.plan, seats: h.seats, seatsBefore: null, seatsBeforeAt: null, seatsSmallerAt: null, createdBy: h.ownerProfileId, createdAt: now() }
      try {
        await db.transaction(async (tx) => {
          await tx.insert(households).values(record)
          await tx.insert(householdMembers).values({ profileId: h.ownerProfileId, householdId: record.id, role: 'owner', kind: 'adult', status: 'active', createdAt: record.createdAt })
          // The payer is always covered by their own plan; the limit is on who else they add.
          const ownerKey = cipher.digest(h.ownerProfileId)
          await openSeat(tx, ownerKey, ownerKey, record.createdAt)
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
        await logSeat(tx, d.householdId, await takeSeat(tx, d.householdId), d.profileId)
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
          // The invite held the seat; who takes it is only known now.
          const [h] = await tx.select({ seats: households.seats }).from(households).where(eq(households.id, row.householdId)).for('update')
          if (!h) throw new HouseholdError('no_household')
          // Unless the plan was made smaller meanwhile: then there is no place left to take.
          const [inside] = await tx
            .select({ n: count() })
            .from(householdMembers)
            .where(and(eq(householdMembers.householdId, row.householdId), eq(householdMembers.status, 'active'), isNull(householdMembers.removedAt)))
          if ((inside?.n ?? 0) >= h.seats) throw new HouseholdError('seats_full')
          await logSeat(tx, row.householdId, h.seats, profileId)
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
      await endSeat(db, householdId, profileId)
      const rows = await db
        .delete(householdMembers)
        .where(and(eq(householdMembers.householdId, householdId), eq(householdMembers.profileId, profileId)))
        .returning({ id: householdMembers.profileId })
      return rows.length > 0
    },

    async markDependentRemoved(householdId, profileId) {
      await endSeat(db, householdId, profileId)
      const rows = await db
        .update(householdMembers)
        .set({ removedAt: now() })
        .where(and(eq(householdMembers.householdId, householdId), eq(householdMembers.profileId, profileId), eq(householdMembers.kind, 'dependent'), isNull(householdMembers.removedAt)))
        .returning({ id: householdMembers.profileId })
      return rows.length > 0
    },

    async deleteHousehold(hid) {
      // Whoever is still in it (the owner, when they leave alone) stops being covered.
      const ownerKey = await payerKey(db, hid)
      if (ownerKey) for (const m of await db.select({ id: householdMembers.profileId }).from(householdMembers).where(and(eq(householdMembers.householdId, hid), eq(householdMembers.status, 'active')))) await endSeat(db, hid, m.id)
      await db.delete(households).where(eq(households.id, hid))
    },

    async placesGiven(householdId, profileIds) {
      const [h] = await db.select({ at: households.seatsSmallerAt }).from(households).where(eq(households.id, householdId))
      const ownerKey = h?.at == null ? null : await payerKey(db, householdId)
      if (h?.at == null || !ownerKey) return null
      const rows = await db
        .select({ key: seatLog.personKey, endedAt: seatLog.endedAt, worked: seatLog.worked })
        .from(seatLog)
        .where(and(eq(seatLog.ownerKey, ownerKey), gte(seatLog.placedAt, h.at)))
      const here = new Map(profileIds.map((id) => [cipher.digest(id), id]))
      return {
        given: rows.flatMap((r) => here.get(r.key) ?? []),
        gone: rows.filter((r) => !here.has(r.key) && r.worked && r.endedAt !== null && r.endedAt > now() - SEAT_YEAR_MS).length,
      }
    },

    async givePlaces(householdId, members) {
      const ownerKey = await payerKey(db, householdId)
      if (!ownerKey || !members.length) return
      await db
        .insert(seatLog)
        .values(members.map((m) => ({ ownerKey, personKey: cipher.digest(m.profileId), startedAt: m.createdAt, endedAt: null, placedAt: now() })))
        .onConflictDoUpdate({ target: [seatLog.ownerKey, seatLog.personKey], set: { placedAt: now() } })
    },

    async sharedPayers() {
      return db
        .select({ payerId: householdMembers.profileId, people: households.seats, peopleBefore: households.seatsBefore, beforeAt: households.seatsBeforeAt })
        .from(householdMembers)
        .innerJoin(households, eq(households.id, householdMembers.householdId))
        .where(and(ne(households.plan, 'free'), gt(households.seats, 1), eq(householdMembers.role, 'owner'), eq(householdMembers.status, 'active')))
        .orderBy(households.createdAt)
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
