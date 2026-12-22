// What the operator needs to see and switch, over all customers: the "hold outgoing letters" switch, heartbeats
// (last backup, last mail webhook), and the counts the health check turns into alerts (apps/api/src/ops.ts).
// Counts and times only: nothing here reads a name, an address or a message.

import { eq, sql } from 'drizzle-orm'
import type { Db } from './client.ts'
import { opsState } from './schema.ts'

export interface OpsState {
  value: Record<string, unknown>
  updatedAt: number
}

export interface QueueHealth {
  queue: string
  /** Jobs that failed after their last retry since `since`. */
  failed: number
  /** Start of the oldest job still running, or null. */
  oldestActiveAt: number | null
  /** When the oldest job that is ready to run became ready, or null: a growing wait means the workers stopped. */
  oldestReadyAt: number | null
  /** End of the newest job that completed (kept by pg-boss for a few days), or null. */
  lastCompletedAt: number | null
}

export interface OpsCounts {
  queues: QueueHealth[]
  /** Events since `since`, by kind: how many, and for how many profiles. Only the kinds asked for. */
  events: Record<string, { n: number; profiles: number }>
  /** Letters sent since `since`, and when the newest and oldest of them went out. */
  letters: { n: number; newestAt: number | null; oldestAt: number | null }
}

export interface OpsStore {
  getOpsState(key: string): Promise<OpsState | null>
  setOpsState(key: string, value: Record<string, unknown>): Promise<void>
  /** Record that something happened now (a webhook arrived). Written at most once a minute per name. */
  touchHeartbeat(name: string): Promise<void>
  opsCounts(opts: { since: number; eventKinds: readonly string[] }): Promise<OpsCounts>
}

export const heartbeatKey = (name: string) => `heartbeat:${name}`

export function createOpsStore(db: Db, now: () => number): OpsStore {
  const lastTouch = new Map<string, number>()
  const ms = (v: unknown): number | null => (v == null ? null : Number(v))

  async function setOpsState(key: string, value: Record<string, unknown>) {
    const updatedAt = now()
    await db.insert(opsState).values({ key, value, updatedAt }).onConflictDoUpdate({ target: opsState.key, set: { value, updatedAt } })
  }

  return {
    async getOpsState(key) {
      const [row] = await db.select().from(opsState).where(eq(opsState.key, key))
      return row ? { value: row.value, updatedAt: row.updatedAt } : null
    },
    setOpsState,
    async touchHeartbeat(name) {
      const t = now()
      if (t - (lastTouch.get(name) ?? 0) < 60_000) return
      lastTouch.set(name, t)
      await setOpsState(heartbeatKey(name), { at: t })
    },

    async opsCounts({ since, eventKinds }) {
      const sinceIso = new Date(since).toISOString()
      // pg-boss keeps its jobs in its own schema. It is absent only when the job queue was never started.
      const [{ present } = { present: false }] = await db.execute<{ present: boolean }>(sql`select to_regclass('pgboss.job') is not null as present`)
      const queues = present
        ? await db.execute<{ queue: string; failed: number; oldest_active: string | null; oldest_ready: string | null; last_completed: string | null }>(sql`
            select name as queue,
              count(*) filter (where state = 'failed' and completed_on >= ${sinceIso}::timestamptz)::int as failed,
              extract(epoch from min(started_on) filter (where state = 'active')) * 1000 as oldest_active,
              extract(epoch from min(start_after) filter (where state in ('created', 'retry') and start_after <= now())) * 1000 as oldest_ready,
              extract(epoch from max(completed_on) filter (where state = 'completed')) * 1000 as last_completed
            from pgboss.job group by name`)
        : []
      const kinds = [...eventKinds]
      const events = kinds.length
        ? await db.execute<{ kind: string; n: number; profiles: number }>(
            sql`select kind, count(*)::int as n, count(distinct user_id)::int as profiles from events where at >= ${since} and kind in (${sql.join(kinds.map((k) => sql`${k}`), sql`, `)}) group by kind`,
          )
        : []
      const [letters] = await db.execute<{ n: number; newest: string | null; oldest: string | null }>(
        sql`select count(*)::int as n, max(at) as newest, min(at) as oldest from messages where direction = 'out' and ref is not null and at >= ${since}`,
      )
      return {
        queues: [...queues].map((q) => ({ queue: q.queue, failed: q.failed, oldestActiveAt: ms(q.oldest_active), oldestReadyAt: ms(q.oldest_ready), lastCompletedAt: ms(q.last_completed) })),
        events: Object.fromEntries([...events].map((e) => [e.kind, { n: e.n, profiles: e.profiles }])),
        letters: { n: letters?.n ?? 0, newestAt: ms(letters?.newest), oldestAt: ms(letters?.oldest) },
      }
    },
  }
}
