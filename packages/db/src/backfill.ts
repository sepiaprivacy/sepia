// One-off: encrypt what was written before a column became encrypted (`pnpm --filter @sepia/api ops
// encrypt-existing`, a step of the release that added the encryption; docs/deploy.md).
//
// The store encrypts on every write and reads old plain values back unchanged, so nothing breaks while plain rows
// remain. They are still readable in the database and in every dump taken until this has run. It can be run any
// number of times, while the API is running: a value that is already ciphertext is left alone.

import { and, eq, isNotNull, or, sql, type AnyColumn } from 'drizzle-orm'
import type { Db } from './client.ts'
import { ENCRYPTED_PREFIX, isEncrypted, type Cipher } from './crypto.ts'
import { customers, events, formRuns, messages, tasks } from './schema.ts'

/** Rows changed, by table. Counts only. */
export type BackfillCounts = { tasks: number; events: number; formRuns: number; messages: number; authorizations: number }

export interface BackfillStore {
  /** Encrypt every plain value left in the columns that are encrypted today. Safe to repeat. */
  encryptExisting(batch?: number): Promise<BackfillCounts>
}

export function createBackfillStore(db: Db, cipher: Cipher): BackfillStore {
  const plain = (col: AnyColumn | ReturnType<typeof sql>) => sql`(${col} is not null and left(${col}, ${ENCRYPTED_PREFIX.length}) <> ${ENCRYPTED_PREFIX})`
  const seal = (v: string | null) => (v == null || isEncrypted(v) ? v : cipher.encrypt(v))

  /** Fetch a batch of rows that still hold a plain value, fix each, repeat until none is left. */
  async function walk<R>(next: () => Promise<R[]>, fix: (row: R) => Promise<void>): Promise<number> {
    let n = 0
    for (;;) {
      const rows = await next()
      for (const row of rows) await fix(row)
      n += rows.length
      if (!rows.length) return n
    }
  }

  return {
    async encryptExisting(batch = 500) {
      const counts: BackfillCounts = { tasks: 0, events: 0, formRuns: 0, messages: 0, authorizations: 0 }

      counts.tasks = await walk(
        () => db.select({ id: tasks.id, title: tasks.title, body: tasks.body, answer: tasks.answer }).from(tasks).where(or(plain(tasks.title), plain(tasks.body), plain(tasks.answer))).limit(batch),
        async (r) => void (await db.update(tasks).set({ title: seal(r.title)!, body: seal(r.body)!, answer: seal(r.answer) }).where(eq(tasks.id, r.id))),
      )

      // An event's data is one sealed JSON string inside the jsonb column; an old row holds the plain object.
      const plainData = sql`(${events.data} is not null and jsonb_typeof(${events.data}) not in ('string', 'null'))`
      counts.events = await walk(
        () => db.select({ id: events.id, summary: events.summary, data: events.data }).from(events).where(or(plain(events.summary), plainData)).limit(batch),
        async (r) => {
          const data = r.data == null || typeof r.data === 'string' ? r.data : cipher.encrypt(JSON.stringify(r.data))
          await db.update(events).set({ summary: seal(r.summary)!, data }).where(eq(events.id, r.id))
        },
      )

      counts.formRuns = await walk(
        () => db.select({ id: formRuns.id, notes: formRuns.notes, finalUrl: formRuns.finalUrl }).from(formRuns).where(or(plain(formRuns.notes), plain(formRuns.finalUrl))).limit(batch),
        async (r) => void (await db.update(formRuns).set({ notes: seal(r.notes)!, finalUrl: seal(r.finalUrl) }).where(eq(formRuns.id, r.id))),
      )

      counts.messages = await walk(
        () =>
          db
            .select({ id: messages.id, fromAddr: messages.fromAddr, toAddr: messages.toAddr, subject: messages.subject, text: messages.text, quote: messages.quote })
            .from(messages)
            .where(or(plain(messages.fromAddr), plain(messages.toAddr), plain(messages.subject), plain(messages.text), plain(messages.quote)))
            .limit(batch),
        async (r) => void (await db.update(messages).set({ fromAddr: seal(r.fromAddr)!, toAddr: seal(r.toAddr)!, subject: seal(r.subject)!, text: seal(r.text)!, quote: seal(r.quote) }).where(eq(messages.id, r.id))),
      )

      // Where and with what the authorization was signed. The signed names were encrypted from the start.
      const field = (name: string) => plain(sql`(${customers.authorization}->>${name})`)
      counts.authorizations = await walk(
        () =>
          db
            .select({ userId: customers.userId, authorization: customers.authorization })
            .from(customers)
            .where(and(isNotNull(customers.authorization), or(field('ip'), field('userAgent'), field('signedName'), field('onBehalfOf'))))
            .limit(batch),
        async (r) => {
          const a = r.authorization!
          const sealed = { ...a, signedName: seal(a.signedName)!, ip: seal(a.ip), userAgent: seal(a.userAgent), ...(a.onBehalfOf ? { onBehalfOf: seal(a.onBehalfOf)! } : {}) }
          await db.update(customers).set({ authorization: sealed }).where(eq(customers.userId, r.userId))
        },
      )

      return counts
    },
  }
}
