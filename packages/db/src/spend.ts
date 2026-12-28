// The spend ledger: rows only, no policy. What a profile may spend is decided in packages/agent/src/budget.ts; this
// writes what was spent and adds it up. Dollars go in and come out as numbers; they are stored as millionths.

import { randomUUID } from 'node:crypto'
import { and, desc, eq, gte, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm'
import { biggerInWindow, type PlanSize } from '@sepia/core'
import type { Db } from './client.ts'
import { peopleSearchScans, spend } from './schema.ts'

/** `lead`: choosing the next step of a case, and checking a page for it. `strategy`: the strategist's look at a company, for no customer. */
export type SpendKind = 'turn' | 'form' | 'scan' | 'research' | 'opt_out' | 'lead' | 'strategy'

export interface SpendEntry {
  kind: SpendKind
  model: string
  usd: number
  /** True when the amount is an estimate (the run reported no cost). */
  estimated?: boolean
  /** A request ref, a scan id or a listing id. */
  ref?: string | null
  /** The broker id, or `ps:<site id>`. */
  target?: string | null
  outcome?: string | null
  steps?: number
}

/** What a browser run reports about itself (FillResult and SearchResult both fit). */
export interface BrowserRun {
  outcome: string
  model: string
  steps: number
  /** Dollars, from the model provider's own bill. Null or absent: the provider gave no figure, which is not zero. */
  costUsd?: number | null | undefined
}

/**
 * The cost of one browser run. The browser service's own figure when it reports one; otherwise an estimate from the
 * model steps it took, marked as such. A run that never reached a model (no model name, or no steps and no cost) cost
 * nothing and gets no row. A reported zero for a run that did take model steps is treated as unknown: stored as "$0,
 * not estimated" it would hide the run from the caps.
 */
export function browserRunCost(run: BrowserRun, stepUsd: number): { usd: number; estimated: boolean } | null {
  const reported = typeof run.costUsd === 'number' && Number.isFinite(run.costUsd) && run.costUsd >= 0 ? run.costUsd : null
  if (reported !== null && reported > 0) return { usd: reported, estimated: false }
  if (!run.model) return null
  if (run.steps > 0) return { usd: run.steps * stepUsd, estimated: true }
  return reported === null ? null : { usd: 0, estimated: false }
}

export interface SpendReport {
  since: number
  /** Dollars per profile in the window, most expensive first. Deleted profiles are one row, `deleted`. */
  profiles: { userId: string; usd: number }[]
  /** Runs and dollars by kind and by how the run ended. */
  outcomes: { kind: SpendKind; outcome: string; runs: number; usd: number; estimatedUsd: number }[]
  /** Dollars by broker or people-search site, most expensive first. */
  targets: { target: string; runs: number; usd: number }[]
}

/**
 * What counts under one `ref`. For the round of a case (its scan) also the forms and mailed links of removals that went out while it was
 * open: their rows name the listing they were for. Between rounds there is no scan, so they stand by themselves.
 */
export const spentUnder = (userId: string, ref: string) =>
  and(eq(spend.userId, userId), or(eq(spend.ref, ref), and(eq(spend.kind, 'opt_out'), sql`exists (select 1 from ${peopleSearchScans} where ${peopleSearchScans.userId} = ${userId} and ${peopleSearchScans.id} = ${ref} and ${spend.at} >= ${peopleSearchScans.startedAt} and ${spend.at} <= coalesce(${peopleSearchScans.finishedAt}, ${spend.at}))`)))

export interface SpendStore {
  addSpend(userId: string, e: SpendEntry): Promise<void>
  /** Record a browser run's cost (see `browserRunCost`). Returns the dollars recorded, 0 when the run cost nothing. */
  /** What one piece of work cost a profile (`ref`: a scan, say), by kind. */
  spentFor(userId: string, ref: string): Promise<Partial<Record<SpendKind, number>>>
  /** The dearest single run of a kind under one `ref`: what the next one may cost. 0 without one. */
  dearestFor(userId: string, ref: string, kind: SpendKind): Promise<number>
  /** The wakings of the lead under one `ref`, oldest first: when, and how each ended. */
  leadRuns(userId: string, ref: string): Promise<{ at: number; outcome: string | null }[]>
  addBrowserSpend(userId: string, kind: SpendKind, run: BrowserRun, extra?: { ref?: string | null; target?: string | null }): Promise<number>
  /** Dollars spent for one profile since a time; only rows of `kinds` when given. */
  spentSince(userId: string, since: number, kinds?: readonly string[]): Promise<number>
  /**
   * What one payer's plan spent since a time, by profile: every run it paid for, also for people who have left
   * or were deleted since (`DELETED_PROFILE`), and what the payer spent while the plan covered only them.
   */
  sharedSpend(payerId: string, since: number, kinds?: readonly string[]): Promise<{ userId: string; usd: number }[]>
  /** The total of `sharedSpend` for each of these payers (operator reports). */
  sharedTotals(payerIds: readonly string[], since: number): Promise<{ payerId: string; usd: number }[]>
  /** For each of these plans, what it spent in the window before it was made smaller (core `limitAfterChange`). 0 when it was not. */
  sharedBeforeChange(payers: readonly (PlanSize & { payerId: string })[], windowMs: number): Promise<number[]>
  /** Dollars spent for every profile together since a time; only rows of `kinds` when given. */
  spentByAllSince(since: number, kinds?: readonly string[]): Promise<number>
  /** Dollars per profile since a time, most expensive first. */
  spendByProfile(since: number, limit?: number): Promise<{ userId: string; usd: number }[]>
  spendReport(since: number): Promise<SpendReport>
}

/** The profile id a deleted profile's rows are kept under. */
export const DELETED_PROFILE = 'deleted'

const toMicro = (usd: number) => Math.max(0, Math.round(usd * 1_000_000))
const toUsd = (micro: number | string | null | undefined) => Number(micro ?? 0) / 1_000_000

export function createSpendStore(db: Db, now: () => number, opts: {
  stepUsd: number
  owner(userId: string): Promise<string>
  /** The profile whose plan for several people pays for this one's work now, or null. Decided in the API (billing.ts `sharedLimitOf`). */
  payerOf(userId: string): Promise<string | null>
  digest(value: string): string
}): SpendStore {
  const total = sql<string>`coalesce(sum(${spend.microUsd}), 0)`

  const store: SpendStore = {
    async addSpend(userId, e) {
      if (!Number.isFinite(e.usd) || e.usd < 0) return
      const payer = await opts.payerOf(userId)
      await db.insert(spend).values({
        id: `spd_${randomUUID().replace(/-/g, '')}`,
        // A run that ends after its profile was deleted still cost money: counted, under no one's id.
        userId: await opts.owner(userId),
        payerKey: payer === null ? null : opts.digest(payer),
        kind: e.kind,
        model: e.model,
        microUsd: toMicro(e.usd),
        estimated: e.estimated ?? false,
        ref: e.ref ?? null,
        target: e.target ?? null,
        outcome: e.outcome ?? null,
        steps: e.steps ?? 0,
        at: now(),
      })
    },

    async addBrowserSpend(userId, kind, run, extra = {}) {
      const cost = browserRunCost(run, opts.stepUsd)
      if (!cost) return 0
      await store.addSpend(userId, { kind, model: run.model, usd: cost.usd, estimated: cost.estimated, outcome: run.outcome, steps: run.steps, ...extra })
      return cost.usd
    },

    async spentSince(userId, since, kinds) {
      const [row] = await db.select({ n: total }).from(spend).where(and(eq(spend.userId, userId), gte(spend.at, since), kinds ? inArray(spend.kind, kinds as SpendKind[]) : undefined))
      return toUsd(row?.n)
    },

    async spentFor(userId, ref) {
      const rows = await db.select({ kind: spend.kind, n: total }).from(spend).where(spentUnder(userId, ref)).groupBy(spend.kind)
      return Object.fromEntries(rows.map((r) => [r.kind, toUsd(r.n)]))
    },

    async dearestFor(userId, ref, kind) {
      const [row] = await db.select({ n: sql<string>`coalesce(max(${spend.microUsd}), 0)` }).from(spend).where(and(eq(spend.userId, userId), eq(spend.ref, ref), eq(spend.kind, kind)))
      return toUsd(row?.n)
    },

    leadRuns(userId, ref) {
      return db.select({ at: spend.at, outcome: spend.outcome }).from(spend).where(and(eq(spend.userId, userId), eq(spend.ref, ref), eq(spend.kind, 'lead'), sql`${spend.outcome} is distinct from 'checked'`)).orderBy(spend.at)
    },

    async sharedSpend(payerId, since, kinds) {
      const rows = await db
        .select({ userId: spend.userId, n: total })
        .from(spend)
        .where(and(gte(spend.at, since), or(eq(spend.payerKey, opts.digest(payerId)), and(eq(spend.userId, payerId), isNull(spend.payerKey))), kinds ? inArray(spend.kind, kinds as SpendKind[]) : undefined))
        .groupBy(spend.userId)
      return rows.map((r) => ({ userId: r.userId, usd: toUsd(r.n) }))
    },

    async sharedTotals(payerIds, since) {
      if (!payerIds.length) return []
      const [paid, own] = await Promise.all([
        db.select({ key: spend.payerKey, n: total }).from(spend).where(and(gte(spend.at, since), isNotNull(spend.payerKey))).groupBy(spend.payerKey),
        db.select({ key: spend.userId, n: total }).from(spend).where(and(gte(spend.at, since), isNull(spend.payerKey))).groupBy(spend.userId),
      ])
      const [byKey, byId] = [new Map(paid.map((r) => [r.key, toUsd(r.n)])), new Map(own.map((r) => [r.key, toUsd(r.n)]))]
      return payerIds.map((payerId) => ({ payerId, usd: (byKey.get(opts.digest(payerId)) ?? 0) + (byId.get(payerId) ?? 0) }))
    },

    async sharedBeforeChange(payers, windowMs) {
      return Promise.all(
        payers.map(async (p) => {
          if (biggerInWindow(p, windowMs, now()) === null) return 0
          const [all, after] = await Promise.all([store.sharedTotals([p.payerId], now() - windowMs), store.sharedTotals([p.payerId], p.beforeAt!)])
          return all[0]!.usd - after[0]!.usd
        }),
      )
    },

    async spentByAllSince(since, kinds) {
      const [row] = await db.select({ n: total }).from(spend).where(and(gte(spend.at, since), kinds ? inArray(spend.kind, kinds as SpendKind[]) : undefined))
      return toUsd(row?.n)
    },

    async spendByProfile(since, limit = 100_000) {
      const rows = await db.select({ userId: spend.userId, n: total }).from(spend).where(gte(spend.at, since)).groupBy(spend.userId).orderBy(desc(total)).limit(limit)
      return rows.map((r) => ({ userId: r.userId, usd: toUsd(r.n) }))
    },

    async spendReport(since) {
      const runs = sql<number>`count(*)::int`
      const [profiles, outcomes, targets] = await Promise.all([
        store.spendByProfile(since),
        db
          .select({ kind: spend.kind, outcome: sql<string>`coalesce(${spend.outcome}, '')`, runs, n: total, est: sql<string>`coalesce(sum(${spend.microUsd}) filter (where ${spend.estimated}), 0)` })
          .from(spend)
          .where(gte(spend.at, since))
          .groupBy(spend.kind, spend.outcome),
        db
          .select({ target: sql<string>`${spend.target}`, runs, n: total })
          .from(spend)
          .where(and(gte(spend.at, since), sql`${spend.target} is not null`))
          .groupBy(spend.target)
          .orderBy(desc(total))
          .limit(200),
      ])
      return {
        since,
        profiles,
        outcomes: outcomes.map((r) => ({ kind: r.kind, outcome: r.outcome, runs: r.runs, usd: toUsd(r.n), estimatedUsd: toUsd(r.est) })),
        targets: targets.map((r) => ({ target: r.target, runs: r.runs, usd: toUsd(r.n) })),
      }
    },
  }
  return store
}
