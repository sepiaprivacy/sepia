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
  /** Subscriptions beside this plan that can still charge the card. */
  stillBilled?: readonly OpenSubscription[] | null
  updatedAt: number
}

/** A subscription that gives no plan now and can still charge the card (contracts `StillBilled`). */
export interface OpenSubscription {
  why: 'unpaid' | 'refunded'
  source: Exclude<EntitlementSource, 'code'>
  /** Since when: the end of the period that was paid for, or the refund. */
  since: number
  sandbox: boolean
  managementUrl: string | null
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
   * or not refreshed since `staleBefore`. Also every one with a subscription that can still charge (`stillBilled`), until it cannot.
   */
  listEntitlementsToRefresh(expiringBefore: number, staleBefore: number, limit?: number): Promise<string[]>
  /** Subscriptions that were refunded and still renew, whatever plan the person has now: how many, and since when the oldest. `tests`: test purchases too. */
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
      const e = { ...rest, source, stillBilled: rest.stillBilled?.length ? [...rest.stillBilled] : null }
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
          or(
            isNotNull(entitlements.stillBilled),
            and(
              ne(entitlements.plan, 'free'),
              notInArray(entitlements.status, ['expired', 'refunded', 'none']),
              or(and(isNotNull(entitlements.expiresAt), lt(entitlements.expiresAt, expiringBefore)), isNull(entitlements.refreshedAt), lt(entitlements.refreshedAt, staleBefore)),
            ),
          ),
        )
        .limit(limit)
      return rows.map((r) => r.userId)
    },

    async refundedStillRenewing(tests) {
      const rows = await db.select({ open: entitlements.stillBilled }).from(entitlements).where(sql`${entitlements.stillBilled} @> '[{"why":"refunded"}]'`)
      const since = rows.flatMap((r) => (r.open ?? []).filter((o) => o.why === 'refunded' && (tests || !o.sandbox)).map((o) => o.since))
      return { n: since.length, oldestAt: since.length ? Math.min(...since) : null }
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
      // Made smaller: the bigger size and the moment it ended stay on record, for the shared limit (core `limitAfterChange`).
      const smaller = sql`${households.seats} > ${seats}`
      // A still bigger size from the last year is carried over with the moment that one ended: a second change does not renew it.
      const carried = sql`(${households.seatsBeforeAt} > ${now() - 365 * 86_400_000} and ${households.seatsBefore} > ${households.seats})`
      await db
        .update(households)
        .set({
          plan,
          seats,
          seatsBefore: sql`case when ${smaller} and ${carried} is not true then ${households.seats} else ${households.seatsBefore} end`,
          seatsBeforeAt: sql`case when ${smaller} and ${carried} is not true then ${now()} else ${households.seatsBeforeAt} end`,
          seatsSmallerAt: sql`case when ${smaller} then ${now()} else ${households.seatsSmallerAt} end`,
        })
        .where(eq(households.id, householdId))
    },
  }
}
