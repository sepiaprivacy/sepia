// The spend ledger: rows only, no policy. What a profile may spend is decided in packages/agent/src/budget.ts; this
// writes what was spent and adds it up. Dollars go in and come out as numbers; they are stored as millionths.

import { randomUUID } from 'node:crypto'
import { and, desc, eq, gte, sql } from 'drizzle-orm'
import type { Db } from './client.ts'
import { spend } from './schema.ts'

export type SpendKind = 'turn' | 'form' | 'scan' | 'research' | 'opt_out'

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
  costUsd?: number | undefined
}

/**
 * The cost of one browser run. The browser service's own figure when it reports one; otherwise an estimate from the
 * model steps it took, marked as such. A run that never reached a model (no model name, or no steps and no cost) cost
 * nothing and gets no row.
 */
export function browserRunCost(run: BrowserRun, stepUsd: number): { usd: number; estimated: boolean } | null {
  if (typeof run.costUsd === 'number' && Number.isFinite(run.costUsd) && run.costUsd >= 0) return run.costUsd > 0 || run.model ? { usd: run.costUsd, estimated: false } : null
  if (!run.model || run.steps <= 0) return null
  return { usd: run.steps * stepUsd, estimated: true }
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

export interface SpendStore {
  addSpend(userId: string, e: SpendEntry): Promise<void>
  /** Record a browser run's cost (see `browserRunCost`). Returns the dollars recorded, 0 when the run cost nothing. */
  addBrowserSpend(userId: string, kind: SpendKind, run: BrowserRun, extra?: { ref?: string | null; target?: string | null }): Promise<number>
  /** Dollars spent for one profile since a time. */
  spentSince(userId: string, since: number): Promise<number>
  /** Dollars spent for every profile together since a time. */
  spentByAllSince(since: number): Promise<number>
  /** Dollars per profile since a time, most expensive first. */
  spendByProfile(since: number, limit?: number): Promise<{ userId: string; usd: number }[]>
  spendReport(since: number): Promise<SpendReport>
}

/** The profile id a deleted profile's rows are kept under. */
export const DELETED_PROFILE = 'deleted'

const toMicro = (usd: number) => Math.max(0, Math.round(usd * 1_000_000))
const toUsd = (micro: number | string | null | undefined) => Number(micro ?? 0) / 1_000_000

export function createSpendStore(db: Db, now: () => number, opts: { stepUsd: number; owner(userId: string): Promise<string> }): SpendStore {
  const total = sql<string>`coalesce(sum(${spend.microUsd}), 0)`

  const store: SpendStore = {
    async addSpend(userId, e) {
      if (!Number.isFinite(e.usd) || e.usd < 0) return
      await db.insert(spend).values({
        id: `spd_${randomUUID().replace(/-/g, '')}`,
        // A run that ends after its profile was deleted still cost money: counted, under no one's id.
        userId: await opts.owner(userId),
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

    async spentSince(userId, since) {
      const [row] = await db.select({ n: total }).from(spend).where(and(eq(spend.userId, userId), gte(spend.at, since)))
      return toUsd(row?.n)
    },

    async spentByAllSince(since) {
      const [row] = await db.select({ n: total }).from(spend).where(gte(spend.at, since))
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
