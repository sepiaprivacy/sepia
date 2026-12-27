// Billing rows: the cached entitlement per account and the webhook events already processed. No policy here: what a
// state means (is the plan in effect, who it covers) is decided in apps/api/src/billing.ts.

import { and, eq, isNotNull, isNull, lt, ne, notInArray, or, sql } from 'drizzle-orm'
import { peopleOf } from '@sepia/core'
import type { PaidPlan } from '@sepia/contracts'
import type { Db } from './client.ts'
import { billingEvents, entitlements, households } from './schema.ts'

export type EntitlementPlan = 'free' | PaidPlan
/** A stored plan as everything above the store knows it: one plan and a number of people. 'family' is read here and nowhere else. */
export const planFrom = <P extends string>(row: { plan: P; people?: number | null }) => ({ plan: (row.plan === 'family' ? 'sepia' : row.plan) as Exclude<P, 'family'>, people: peopleOf(row.plan, row.people) })
export type EntitlementPeriod = 'monthly' | 'yearly'
export type EntitlementStatus = 'none' | 'active' | 'cancelled' | 'billing_issue' | 'paused' | 'expired' | 'refunded'
/** `code` is never stored in this table: it marks a plan read from `access_grants` (apps/api/src/billing.ts `entitlementFromGrant`). */
export type EntitlementSource = 'app_store' | 'play_store' | 'web' | 'promotional' | 'other' | 'code'

export interface EntitlementRecord {
  userId: string
  plan: EntitlementPlan
  /** How many people the plan covers. 0 without one. */
  people: number
  period: EntitlementPeriod | null
  status: EntitlementStatus
  source: EntitlementSource | null
  productId: string | null
  pendingProductId: string | null
  expiresAt: number | null
  graceExpiresAt: number | null
  willRenew: boolean
  managementUrl: string | null
  sandbox: boolean
  lastEventAt: number | null
  refreshedAt: number | null
  updatedAt: number
}

export type EntitlementInput = Omit<EntitlementRecord, 'userId' | 'updatedAt'>

export interface BillingStore {
  getEntitlement(userId: string): Promise<EntitlementRecord | null>
  saveEntitlement(userId: string, e: EntitlementInput): Promise<EntitlementRecord>
  /** True if this webhook event id was already processed. */
  billingEventSeen(id: string): Promise<boolean>
  /** Record a processed webhook event. Returns false if it was already recorded (a concurrent duplicate). */
  recordBillingEvent(e: { id: string; userId: string | null; type: string; at: number }): Promise<boolean>
  /**
   * Paid accounts (not already expired or refunded) whose state should be re-read: expiring before `expiringBefore`,
   * or not refreshed since `staleBefore`. Also every refunded one that is still set to renew, until it is not.
   */
  listEntitlementsToRefresh(expiringBefore: number, staleBefore: number, limit?: number): Promise<string[]>
  /** Plans that were refunded and still renew where they were bought: how many, and since when the oldest. `tests`: test purchases too. */
  refundedStillRenewing(tests: boolean): Promise<{ n: number; oldestAt: number | null }>
  /** Paid accounts still marked as on (not expired, refunded or none) whose expiry and grace both passed before `before`. */
  listLapsedEntitlements(before: number, limit?: number): Promise<string[]>
  /** Set a household's plan and seats (the owner's entitlement changed). Members already in keep their rows. */
  setHouseholdPlan(householdId: string, plan: EntitlementPlan, seats: number): Promise<void>
}

export function createBillingStore(db: Db, now: () => number): BillingStore {
  return {
    async getEntitlement(userId) {
      const [row] = await db.select().from(entitlements).where(eq(entitlements.userId, userId))
      return row ? { ...row, ...planFrom(row), period: row.period ?? null, source: row.source ?? null } : null
    },

    async saveEntitlement(userId, { source, ...rest }) {
      // This table is a copy of what the stores say. A plan from a code stored here would be erased by the next read.
      if (source === 'code') throw new Error('a plan from an access code belongs in access_grants')
      const e = { ...rest, source }
      const values = { ...e, userId, updatedAt: now() }
      const [row] = await db.insert(entitlements).values(values).onConflictDoUpdate({ target: entitlements.userId, set: { ...e, updatedAt: values.updatedAt } }).returning()
      return { ...row!, ...planFrom(row!), period: row!.period ?? null, source: row!.source ?? null }
    },

    async billingEventSeen(id) {
      const [row] = await db.select({ id: billingEvents.id }).from(billingEvents).where(eq(billingEvents.id, id))
      return !!row
    },

    async recordBillingEvent(e) {
      const rows = await db
        .insert(billingEvents)
        .values({ ...e, receivedAt: now() })
        .onConflictDoNothing({ target: billingEvents.id })
        .returning({ id: billingEvents.id })
      return rows.length > 0
    },

    async listEntitlementsToRefresh(expiringBefore, staleBefore, limit = 500) {
      const rows = await db
        .select({ userId: entitlements.userId })
        .from(entitlements)
        .where(
          and(
            ne(entitlements.plan, 'free'),
            or(
              and(eq(entitlements.status, 'refunded'), eq(entitlements.willRenew, true)),
              and(
                notInArray(entitlements.status, ['expired', 'refunded', 'none']),
                or(and(isNotNull(entitlements.expiresAt), lt(entitlements.expiresAt, expiringBefore)), isNull(entitlements.refreshedAt), lt(entitlements.refreshedAt, staleBefore)),
              ),
            ),
          ),
        )
        .limit(limit)
      return rows.map((r) => r.userId)
    },

    async refundedStillRenewing(tests) {
      const [row] = await db
        .select({ n: sql<number>`count(*)::int`, oldestAt: sql<string | null>`min(coalesce(${entitlements.lastEventAt}, ${entitlements.refreshedAt}, ${entitlements.updatedAt}))` })
        .from(entitlements)
        .where(and(eq(entitlements.status, 'refunded'), eq(entitlements.willRenew, true), ...(tests ? [] : [eq(entitlements.sandbox, false)])))
      return { n: row?.n ?? 0, oldestAt: row?.oldestAt == null ? null : Number(row.oldestAt) }
    },

    async listLapsedEntitlements(before, limit = 500) {
      const rows = await db
        .select({ userId: entitlements.userId })
        .from(entitlements)
        .where(and(ne(entitlements.plan, 'free'), notInArray(entitlements.status, ['expired', 'refunded', 'none']), isNotNull(entitlements.expiresAt), lt(entitlements.expiresAt, before), or(isNull(entitlements.graceExpiresAt), lt(entitlements.graceExpiresAt, before))))
        .limit(limit)
      return rows.map((r) => r.userId)
    },

    async setHouseholdPlan(householdId, plan, seats) {
      // Made smaller: the bigger size and the moment it ended stay on record, for the shared limit (core `sizeInWindow`).
      const smaller = sql`${households.seats} > ${seats}`
      await db
        .update(households)
        .set({
          plan,
          seats,
          seatsBefore: sql`case when ${smaller} then greatest(${households.seats}, case when ${households.seatsBeforeAt} > ${now() - 365 * 86_400_000} then ${households.seatsBefore} end) else ${households.seatsBefore} end`,
          seatsBeforeAt: sql`case when ${smaller} then ${now()} else ${households.seatsBeforeAt} end`,
        })
        .where(eq(households.id, householdId))
    },
  }
}
