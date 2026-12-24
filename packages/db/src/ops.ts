// What the operator needs to see and switch, over all customers: the "hold outgoing letters" switch, heartbeats
// (last backup, last mail webhook), and the counts the health check turns into alerts (apps/api/src/ops.ts).
// Counts and times only: nothing here reads a name, an address or a message.

import type { AgentTrigger } from '@sepia/contracts'
import { and, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm'
import { user } from './auth-schema.ts'
import type { Db } from './client.ts'
import type { Cipher } from './crypto.ts'
import { customers, deletionLog, heldTurns, mailboxTombstones, messages, opsState, peopleSearchListings, requests } from './schema.ts'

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

/** How many of something wait, and since when the oldest of them. */
export interface Waiting {
  n: number
  oldestAt: number | null
}

/** Work that stands still until the operator does something. Nothing else moves it: no deadline, no retry. */
export interface WaitingOnOperator {
  /** Requests on the stuck list (`removals stuck`), since they got there. */
  stuck: Waiting
  /** Replies held until a sender domain is approved or rejected (`removals senders`), since they were held. */
  heldReplies: Waiting
  /** People-search listings whose opt-out Sepia gave up on, since it did. */
  failedListings: Waiting
  /** Opt-outs that were sent and are not proven gone yet, since the oldest was sent. */
  unprovenOptOuts: Waiting
}

export interface OpsStore {
  waitingOnOperator(): Promise<WaitingOnOperator>
  getOpsState(key: string): Promise<OpsState | null>
  setOpsState(key: string, value: Record<string, unknown>): Promise<void>
  /**
   * Count one email that went out, in the current calendar month (UTC). `outside`: it went to somebody who is not us,
   * which shows that the provider lets us send.
   */
  countMailSent(outside: boolean): Promise<void>
  /** Emails sent this calendar month (UTC), and when the last one to somebody outside went out. */
  mailSent(): Promise<{ n: number; lastOutsideAt: number | null }>
  /** The login behind an address, or null (the operator's own account, for a push when email is down). */
  loginByEmail(email: string): Promise<string | null>
  /** Record that something happened now (a webhook arrived). Written at most once a minute per name. */
  touchHeartbeat(name: string): Promise<void>
  opsCounts(opts: { since: number; eventKinds: readonly string[] }): Promise<OpsCounts>
  /** Every live tombstone: the keyed hash of a deleted profile's mailbox and when it lapses. No address. */
  listMailboxTombstones(): Promise<{ addressHash: string; expiresAt: number }[]>
  /** The keyed hash of the id of every profile deleted in the last `tombstoneDays`, and when. No id. */
  listDeletedProfileHashes(): Promise<{ profileHash: string; deletedAt: number }[]>
  /**
   * Profiles and logins in this database that were deleted before: their id, or their mailbox, hashes to one of
   * these. After a backup is restored these are the people who deleted their data after the backup was taken and are
   * back in the database (apps/api/src/restore.ts). Matching by id finds those who never had a mailbox.
   */
  profilesDeletedBefore(hashes: { mailboxes: readonly string[]; profiles: readonly string[] }): Promise<string[]>
  /**
   * Remember a turn that did not run because outgoing work is held: the profile and what woke it. One per profile
   * and kind of trigger; a later one of the same kind replaces the earlier.
   */
  holdTurn(userId: string, trigger: AgentTrigger): Promise<void>
  /** Take every remembered turn out of the list, to queue them again. */
  takeHeldTurns(): Promise<{ userId: string; trigger: AgentTrigger }[]>
}

const MAIL_SENT_KEY = 'mail_sent'
export const heartbeatKey = (name: string) => `heartbeat:${name}`

export function createOpsStore(db: Db, cipher: Cipher, now: () => number): OpsStore {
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
    async waitingOnOperator() {
      const n = sql<number>`count(*)::int`
      const one = async (rows: Promise<{ n: number; oldestAt: unknown }[]>): Promise<Waiting> => {
        const [row] = await rows
        return { n: row?.n ?? 0, oldestAt: ms(row?.oldestAt) }
      }
      const [stuck, heldReplies, failedListings, unprovenOptOuts] = await Promise.all([
        one(db.select({ n, oldestAt: sql`min(${requests.updatedAt})` }).from(requests).where(eq(requests.state, 'stuck'))),
        one(db.select({ n, oldestAt: sql`min(${messages.heldAt})` }).from(messages).where(and(eq(messages.direction, 'in'), isNotNull(messages.heldAt)))),
        one(db.select({ n, oldestAt: sql`min(${peopleSearchListings.updatedAt})` }).from(peopleSearchListings).where(eq(peopleSearchListings.status, 'failed'))),
        one(db.select({ n, oldestAt: sql`min(${peopleSearchListings.submittedAt})` }).from(peopleSearchListings).where(inArray(peopleSearchListings.status, ['submitted', 'awaiting_email', 'opted_out']))),
      ])
      return { stuck, heldReplies, failedListings, unprovenOptOuts }
    },
    async countMailSent(outside) {
      const at = now()
      const month = new Date(at).toISOString().slice(0, 7)
      // One statement, so two emails sent at the same moment are both counted. A new month starts at 1.
      await db
        .insert(opsState)
        .values({ key: MAIL_SENT_KEY, value: { month, n: 1, lastOutsideAt: outside ? at : null }, updatedAt: at })
        .onConflictDoUpdate({
          target: opsState.key,
          set: { value: sql`jsonb_build_object('month', ${month}::text, 'n', case when ${opsState.value}->>'month' = ${month} then (${opsState.value}->>'n')::int + 1 else 1 end, 'lastOutsideAt', ${outside ? sql`${at}::bigint` : sql`${opsState.value}->'lastOutsideAt'`})`, updatedAt: at },
        })
    },
    async mailSent() {
      const [row] = await db.select().from(opsState).where(eq(opsState.key, MAIL_SENT_KEY))
      const same = row?.value.month === new Date(now()).toISOString().slice(0, 7)
      return { n: same ? Number(row!.value.n) : 0, lastOutsideAt: typeof row?.value.lastOutsideAt === 'number' ? row.value.lastOutsideAt : null }
    },
    async loginByEmail(email) {
      const [row] = await db.select({ id: user.id }).from(user).where(sql`lower(${user.email}) = ${email.trim().toLowerCase()}`)
      return row?.id ?? null
    },
    async touchHeartbeat(name) {
      const t = now()
      if (t - (lastTouch.get(name) ?? 0) < 60_000) return
      lastTouch.set(name, t)
      await setOpsState(heartbeatKey(name), { at: t })
    },

    async listMailboxTombstones() {
      return db.select({ addressHash: mailboxTombstones.addressHash, expiresAt: mailboxTombstones.expiresAt }).from(mailboxTombstones).where(gte(mailboxTombstones.expiresAt, now()))
    },
    async listDeletedProfileHashes() {
      const rows = await db.select({ profileHash: deletionLog.profileHash, deletedAt: deletionLog.at }).from(deletionLog).where(isNotNull(deletionLog.profileHash))
      return rows.map((r) => ({ profileHash: r.profileHash!, deletedAt: r.deletedAt }))
    },
    async profilesDeletedBefore(hashes) {
      const mailboxes = new Set(hashes.mailboxes)
      const profiles = new Set(hashes.profiles)
      if (!mailboxes.size && !profiles.size) return []
      // Hashes are keyed, so they are computed here, row by row: SQL cannot do it. Only run after a restore.
      const rows = await db.select({ userId: customers.userId, mailbox: customers.mailbox }).from(customers)
      const logins = await db.select({ id: user.id }).from(user)
      const found = new Set<string>()
      for (const r of rows) if (profiles.has(cipher.digest(r.userId)) || (r.mailbox && mailboxes.has(cipher.digest(r.mailbox.toLowerCase())))) found.add(r.userId)
      // A login whose profile row is missing is still a person who asked to be deleted.
      for (const l of logins) if (profiles.has(cipher.digest(l.id))) found.add(l.id)
      return [...found]
    },

    async holdTurn(userId, trigger) {
      // Inbound mail and a people-search run pass checks a plain wake-up does not (runtime.ts), so each kind is kept.
      const kind = trigger.type === 'user' ? `user:${(trigger.note ?? '').slice(0, 60)}` : trigger.type
      await db.insert(heldTurns).values({ userId, kind, trigger, at: now() }).onConflictDoUpdate({ target: [heldTurns.userId, heldTurns.kind], set: { trigger, at: now() } })
    },
    async takeHeldTurns() {
      const rows = await db.delete(heldTurns).returning({ userId: heldTurns.userId, trigger: heldTurns.trigger, at: heldTurns.at })
      return rows.sort((a, b) => a.at - b.at).map((r) => ({ userId: r.userId, trigger: r.trigger }))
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
