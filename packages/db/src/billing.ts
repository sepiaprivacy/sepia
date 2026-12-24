// Billing rows: the cached entitlement per account and the webhook events already processed. No policy here: what a
// state means (is the plan in effect, who it covers) is decided in apps/api/src/billing.ts.

import { and, eq, isNotNull, isNull, lt, ne, notInArray, or } from 'drizzle-orm'
import type { Db } from './client.ts'
import { billingEvents, entitlements, households } from './schema.ts'

export type EntitlementPlan = 'free' | 'sepia' | 'family'
export type EntitlementPeriod = 'monthly' | 'yearly'
export type EntitlementStatus = 'none' | 'active' | 'cancelled' | 'billing_issue' | 'paused' | 'expired' | 'refunded'
/** `code` is never stored in this table: it marks a plan read from `access_grants` (apps/api/src/billing.ts `entitlementFromGrant`). */
export type EntitlementSource = 'app_store' | 'play_store' | 'web' | 'promotional' | 'other' | 'code'

export interface EntitlementRecord {
  userId: string
  plan: EntitlementPlan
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
   * or not refreshed since `staleBefore`.
   */
  listEntitlementsToRefresh(expiringBefore: number, staleBefore: number, limit?: number): Promise<string[]>
  /** Paid accounts still marked as on (not expired, refunded or none) whose expiry and grace both passed before `before`. */
  listLapsedEntitlements(before: number, limit?: number): Promise<string[]>
  /** Set a household's plan and seats (the owner's entitlement changed). Members already in keep their rows. */
  setHouseholdPlan(householdId: string, plan: EntitlementPlan, seats: number): Promise<void>
}

export function createBillingStore(db: Db, now: () => number): BillingStore {
  return {
    async getEntitlement(userId) {
      const [row] = await db.select().from(entitlements).where(eq(entitlements.userId, userId))
      return row ? { ...row, period: row.period ?? null, source: row.source ?? null } : null
    },

    async saveEntitlement(userId, { source, ...rest }) {
      // This table is a copy of what the stores say. A plan from a code stored here would be erased by the next read.
      if (source === 'code') throw new Error('a plan from an access code belongs in access_grants')
      const e = { ...rest, source }
      const values = { ...e, userId, updatedAt: now() }
      const [row] = await db.insert(entitlements).values(values).onConflictDoUpdate({ target: entitlements.userId, set: { ...e, updatedAt: values.updatedAt } }).returning()
      return { ...row!, period: row!.period ?? null, source: row!.source ?? null }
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
            notInArray(entitlements.status, ['expired', 'refunded', 'none']),
            or(and(isNotNull(entitlements.expiresAt), lt(entitlements.expiresAt, expiringBefore)), isNull(entitlements.refreshedAt), lt(entitlements.refreshedAt, staleBefore)),
          ),
        )
        .limit(limit)
      return rows.map((r) => r.userId)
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
      await db.update(households).set({ plan, seats }).where(eq(households.id, householdId))
    },
  }
}
