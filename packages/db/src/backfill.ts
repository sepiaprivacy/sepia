// One-off: bring rows written before a rule up to it (`pnpm --filter @sepia/api ops encrypt-existing`, a step of the
// release that added the rule; docs/deploy.md). Two rules: columns that are encrypted today, and sign-in sessions,
// which keep a device label and the network part of the address, never the browser's own string or the full address.
//
// The store encrypts on every write and reads old plain values back unchanged, so nothing breaks while plain rows
// remain. They are still readable in the database and in every dump taken until this has run. It can be run any
// number of times, while the API is running: a value that already follows the rule is left alone, and every write
// here is "set it only if it still holds what I read". A row the API changed in between (an authorization withdrawn
// or signed again, a card answered) keeps the API's value: it is read again in the next batch if it is still plain.

import { and, eq, isNotNull, or, sql, type AnyColumn, type SQL } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import { describeDevice, ipHint } from '@sepia/core'
import { session } from './auth-schema.ts'
import type { Db } from './client.ts'
import { ENCRYPTED_PREFIX, isEncrypted, type Cipher } from './crypto.ts'
import { customers, events, formRuns, messages, tasks } from './schema.ts'

/** Rows changed, by table. Counts only. */
export type BackfillCounts = { tasks: number; events: number; formRuns: number; messages: number; authorizations: number; sessions: number }

export interface BackfillStore {
  /** Encrypt every plain value left in the columns that are encrypted today, and shorten what old sessions hold. Safe to repeat. */
  encryptExisting(batch?: number): Promise<BackfillCounts>
}

/** `afterRead` runs between reading a batch and writing it: for the test that changes a row in that moment. */
export function createBackfillStore(db: Db, cipher: Cipher, opts: { afterRead?: () => Promise<void> } = {}): BackfillStore {
  const plain = (col: AnyColumn | SQL) => sql`(${col} is not null and left(${col}, ${ENCRYPTED_PREFIX.length}) <> ${ENCRYPTED_PREFIX})`

  /**
   * Fetch a batch of rows that still break the rule, fix each, repeat until none is left. `fix` says whether it
   * changed the row. A batch in which nothing changed ends the walk: every row in it was changed by the API in the
   * same moment, and the next run of the command picks up whatever is still left.
   */
  async function walk<R>(next: () => Promise<R[]>, fix: (row: R) => Promise<boolean>): Promise<number> {
    let n = 0
    for (;;) {
      const rows = await next()
      if (rows.length) await opts.afterRead?.()
      let changed = 0
      for (const row of rows) if (await fix(row)) changed++
      n += changed
      if (!rows.length || !changed) return n
    }
  }

  /** Compare and set one column: write `next` only where the row still holds `old`. True when it was written. */
  async function swap(table: PgTable, key: SQL, col: AnyColumn, old: SQL, next: SQL): Promise<boolean> {
    const rows = await db.execute(sql`update ${table} set ${sql.identifier(col.name)} = ${next} where ${key} and ${col} = ${old} returning 1`)
    return rows.length > 0
  }
  /** Seal every plain text column of one row, each by itself, so a column the API wrote meanwhile is not touched. */
  async function sealRow(table: PgTable, key: SQL, cols: [AnyColumn, string | null][]): Promise<boolean> {
    let changed = false
    for (const [col, value] of cols) {
      if (value == null || isEncrypted(value)) continue
      if (await swap(table, key, col, sql`${value}`, sql`${cipher.encrypt(value)}`)) changed = true
    }
    return changed
  }
  const json = (v: unknown) => sql`${JSON.stringify(v)}::jsonb`

  return {
    async encryptExisting(batch = 500) {
      const counts: BackfillCounts = { tasks: 0, events: 0, formRuns: 0, messages: 0, authorizations: 0, sessions: 0 }

      counts.tasks = await walk(
        () => db.select({ id: tasks.id, title: tasks.title, body: tasks.body, answer: tasks.answer }).from(tasks).where(or(plain(tasks.title), plain(tasks.body), plain(tasks.answer))).limit(batch),
        (r) => sealRow(tasks, sql`${tasks.id} = ${r.id}`, [[tasks.title, r.title], [tasks.body, r.body], [tasks.answer, r.answer]]),
      )

      // An event's data is one sealed JSON string inside the jsonb column; an old row holds the plain object.
      const plainData = sql`(${events.data} is not null and jsonb_typeof(${events.data}) not in ('string', 'null'))`
      counts.events = await walk(
        () => db.select({ id: events.id, summary: events.summary, data: events.data }).from(events).where(or(plain(events.summary), plainData)).limit(batch),
        async (r) => {
          const key = sql`${events.id} = ${r.id}`
          const summary = await sealRow(events, key, [[events.summary, r.summary]])
          const data = r.data != null && typeof r.data !== 'string' && (await swap(events, key, events.data, json(r.data), json(cipher.encrypt(JSON.stringify(r.data)))))
          return summary || data
        },
      )

      counts.formRuns = await walk(
        () => db.select({ id: formRuns.id, notes: formRuns.notes, finalUrl: formRuns.finalUrl }).from(formRuns).where(or(plain(formRuns.notes), plain(formRuns.finalUrl))).limit(batch),
        (r) => sealRow(formRuns, sql`${formRuns.id} = ${r.id}`, [[formRuns.notes, r.notes], [formRuns.finalUrl, r.finalUrl]]),
      )

      counts.messages = await walk(
        () =>
          db
            .select({ id: messages.id, fromAddr: messages.fromAddr, toAddr: messages.toAddr, subject: messages.subject, text: messages.text, quote: messages.quote })
            .from(messages)
            .where(or(plain(messages.fromAddr), plain(messages.toAddr), plain(messages.subject), plain(messages.text), plain(messages.quote)))
            .limit(batch),
        (r) => sealRow(messages, sql`${messages.id} = ${r.id}`, [[messages.fromAddr, r.fromAddr], [messages.toAddr, r.toAddr], [messages.subject, r.subject], [messages.text, r.text], [messages.quote, r.quote]]),
      )

      // Where and with what the authorization was signed. The signed names were encrypted from the start. The whole
      // value is one JSON document, so it is swapped as one: only if it is still the document that was read. A person
      // who withdrew or signed again in between keeps what they did.
      const field = (name: string) => plain(sql`(${customers.authorization}->>${name})`)
      const seal = (v: string | null) => (v == null || isEncrypted(v) ? v : cipher.encrypt(v))
      counts.authorizations = await walk(
        () =>
          db
            .select({ userId: customers.userId, authorization: customers.authorization })
            .from(customers)
            .where(and(isNotNull(customers.authorization), or(field('ip'), field('userAgent'), field('signedName'), field('onBehalfOf'))))
            .limit(batch),
        (r) => {
          const a = r.authorization!
          const sealed = { ...a, signedName: seal(a.signedName)!, ip: seal(a.ip), userAgent: seal(a.userAgent), ...(a.onBehalfOf != null ? { onBehalfOf: seal(a.onBehalfOf)! } : {}) }
          return swap(customers, sql`${customers.userId} = ${r.userId}`, customers.authorization, json(a), json(sealed))
        },
      )

      // Sign-in sessions from before the API shortened them on creation (apps/api auth.ts): the full address becomes
      // its network part, the browser's own string a label such as "Chrome on Mac". Both leave a shortened value alone.
      const fullIp = sql`(${session.ipAddress} is not null and right(${session.ipAddress}, 2) <> '.x' and right(${session.ipAddress}, 2) <> ':…')`
      const rawAgent = sql`(${session.userAgent} is not null and position('/' in ${session.userAgent}) > 0)`
      counts.sessions = await walk(
        () => db.select({ id: session.id, ip: session.ipAddress, userAgent: session.userAgent }).from(session).where(or(fullIp, rawAgent)).limit(batch),
        async (r) => {
          const key = sql`${session.id} = ${r.id}`
          let changed = false
          if (r.ip != null && ipHint(r.ip) !== r.ip && (await swap(session, key, session.ipAddress, sql`${r.ip}`, sql`${ipHint(r.ip)}`))) changed = true
          if (r.userAgent != null && describeDevice(r.userAgent) !== r.userAgent && (await swap(session, key, session.userAgent, sql`${r.userAgent}`, sql`${describeDevice(r.userAgent)}`))) changed = true
          return changed
        },
      )

      return counts
    },
  }
}
