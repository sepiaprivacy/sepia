// What the update emails and the progress page are made from: the ledger of messages already written (so nothing is told
// twice), and the plain record of what happened to one profile. docs/customer-updates.md.
//
// The record is counted from what really exists: a letter is an event that is written only after the letter went out, a
// reply is a stored message that passed the sender check and was read, a form is a run whose confirmation was seen, a
// page gone is a listing whose own page was read again. No text of a letter, reply or listing is read here.

import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm'
import type { UpdateMessage } from '@sepia/contracts'
import type { LetterKind, ReplyKind, RequestState, StuckReason } from '@sepia/core'
import { session, user } from './auth-schema.ts'
import type { Db } from './client.ts'
import type { Cipher } from './crypto.ts'
import { complaints, customers, customerUpdateKeys, customerUpdates, events, formRuns, messages, peopleSearchOptOuts, peopleSearchResults, peopleSearchScans, requests, type UpdateTold } from './schema.ts'

export type { ToldOfProfile, UpdateTold } from './schema.ts'

export interface UpdateLogin {
  userId: string
  timeZone: string | null
  jurisdiction: string | null
  region: string | null
  country: string | null
}

export interface LedgerRow {
  id: string
  kind: string
  status: 'claimed' | 'sent' | 'kept' | 'failed'
  day: string
  told: UpdateTold
  at: number
  /** The email said only that there is something to read. */
  discreet: boolean
}

export interface StoredUpdate extends LedgerRow {
  message: UpdateMessage
}

export interface ProgressRecord {
  requests: { ref: string; brokerId: string; state: RequestState; channel: string; sentAt: number | null; dueAt: number | null; closedAt: number | null; stuckReason: StuckReason | null; updatedAt: number }[]
  /** Every letter that went out, oldest first. `letter: 'request'` is the first one. `id`: the message itself, for the letters after the first. */
  letters: { ref: string; at: number; letter: LetterKind; id?: string }[]
  /** Letters the company's mail server took: delivered, not read. */
  delivered: { ref: string; at: number }[]
  /** Replies that passed the sender check and were read. `at`: when it was read, so none falls between two messages. */
  replies: { id: string; ref: string; at: number; kind: ReplyKind; receivedAt: number }[]
  /** Web forms that went through, with the confirmation seen on the page. */
  forms: { id: string; ref: string; at: number }[]
  /** Opt-outs really submitted to a people-search site. */
  optOuts: { listingId: string; at: number }[]
  /** Times a listing's own page was read again and no longer showed the person. Without one, "removed" is not proof. */
  checkedGone: { listingId: string; at: number }[]
  /** A page that was gone and showed the person again. */
  back: { id: string; listingId: string; at: number }[]
  scans: { id: string; trigger: string; status: string; sitesTotal: number; sitesSearched: number; startedAt: number; finishedAt: number | null }[]
  /** One row for each site searched in each scan. */
  sites: { siteId: string; scanId: string; outcome: string; why?: string | null; at: number }[]
  complaints: { id: string; status: 'ready' | 'filed' | 'resolved'; companies: number; filedAt: number | null }[]
  /** The newest event of each kind that says something on our side stood still. */
  trouble: { limit: number | null; browser: number | null }
}

export interface UpdatesStore {
  /** Every login with a profile that is not being deleted: whom the updates job looks at. */
  updateLogins(): Promise<UpdateLogin[]>
  /** The time zone the app reported. Returns false when it was that already. */
  setTimeZone(userId: string, timeZone: string): Promise<boolean>
  /**
   * The app was open at this time or later, as far as the sign-in sessions show it: they are renewed about once a day
   * while in use. Nothing is recorded for this. null: no session.
   */
  lastSessionAt(userId: string): Promise<number | null>
  /** Everything ever written to this login, newest first, without the words. */
  updateLedger(userId: string): Promise<LedgerRow[]>
  updateKeys(userId: string): Promise<Set<string>>
  /**
   * Takes every key for one message, or none. Null: one of them is used, so this message (or one in its place) was already
   * written. In one transaction, so two runs at the same moment cannot both get it.
   */
  claimUpdate(u: { userId: string; kind: string; keys: readonly string[]; day: string; told: UpdateTold; message: UpdateMessage; discreet: boolean; at?: number }): Promise<string | null>
  /** Takes keys without a message of its own (an alert on the phone, a plan email). All of them, or none and false. */
  claimKeys(userId: string, keys: readonly string[]): Promise<boolean>
  releaseKeys(userId: string, keys: readonly string[]): Promise<void>
  /** `failed` gives the keys back, so the message is written again from what is true then. */
  finishUpdate(id: string, status: 'sent' | 'kept' | 'failed'): Promise<void>
  /** Messages that were sent or kept, newest first, with their words. */
  listUpdates(userId: string, limit?: number): Promise<StoredUpdate[]>
  getUpdate(userId: string, id: string): Promise<StoredUpdate | null>
  progressRecord(profileId: string): Promise<ProgressRecord>
  /** Part of profile deletion (same transaction). */
  deleteUpdates(tx: Pick<Db, 'delete' | 'update'>, userId: string): Promise<Record<string, number>>
}

export function createUpdatesStore(db: Db, cipher: Cipher, now: () => number): UpdatesStore {
  const open = (stored: unknown): Record<string, unknown> => {
    const v = typeof stored === 'string' ? (JSON.parse(cipher.decrypt(stored)) as unknown) : stored
    return (v ?? {}) as Record<string, unknown>
  }
  const row = (r: typeof customerUpdates.$inferSelect): StoredUpdate => ({ id: r.id, kind: r.kind, status: r.status, day: r.day, told: r.told, at: r.at, discreet: r.discreet, message: JSON.parse(cipher.decrypt(r.content)) as UpdateMessage })

  return {
    async updateLogins() {
      const rows = await db
        .select({ userId: customers.userId, timeZone: customers.timeZone, jurisdiction: customers.jurisdiction, region: customers.region, country: customers.country })
        .from(customers)
        .innerJoin(user, eq(user.id, customers.userId))
        .where(ne(customers.status, 'deleting'))
        .orderBy(asc(customers.createdAt))
      return rows.map((r) => ({ ...r, region: r.region == null ? null : cipher.decrypt(r.region) }))
    },

    async setTimeZone(userId, timeZone) {
      const rows = await db.update(customers).set({ timeZone }).where(and(eq(customers.userId, userId), sql`${customers.timeZone} is distinct from ${timeZone}`)).returning({ id: customers.userId })
      return rows.length > 0
    },

    async lastSessionAt(userId) {
      const [r] = await db.select({ at: session.updatedAt }).from(session).where(eq(session.userId, userId)).orderBy(desc(session.updatedAt)).limit(1)
      return r ? r.at.getTime() : null
    },

    async updateLedger(userId) {
      return db
        .select({ id: customerUpdates.id, kind: customerUpdates.kind, status: customerUpdates.status, day: customerUpdates.day, told: customerUpdates.told, at: customerUpdates.at, discreet: customerUpdates.discreet })
        .from(customerUpdates)
        .where(eq(customerUpdates.userId, userId))
        .orderBy(desc(customerUpdates.at))
    },

    async updateKeys(userId) {
      return new Set((await db.select({ key: customerUpdateKeys.key }).from(customerUpdateKeys).where(eq(customerUpdateKeys.userId, userId))).map((r) => r.key))
    },

    async claimUpdate(u) {
      const id = `upd_${randomUUID().replace(/-/g, '')}`
      const keys = [...new Set(u.keys)].sort()
      if (!keys.length) throw new Error('claimUpdate: a message needs a key')
      return db.transaction(async (tx) => {
        // An account on its way out gets nothing written under its id. The lock also holds a deletion back until this is done.
        const [alive] = await tx.select({ status: customers.status }).from(customers).where(eq(customers.userId, u.userId)).for('share')
        if (!alive || alive.status === 'deleting') return null
        const got = await tx.insert(customerUpdateKeys).values(keys.map((key) => ({ userId: u.userId, key, updateId: id }))).onConflictDoNothing().returning({ key: customerUpdateKeys.key })
        if (got.length !== keys.length) {
          await tx.delete(customerUpdateKeys).where(and(eq(customerUpdateKeys.userId, u.userId), eq(customerUpdateKeys.updateId, id)))
          return null
        }
        await tx.insert(customerUpdates).values({ id, userId: u.userId, kind: u.kind, status: 'claimed', day: u.day, told: u.told, subject: cipher.encrypt(u.message.subject), content: cipher.encrypt(JSON.stringify(u.message)), discreet: u.discreet, at: u.at ?? now() })
        return id
      })
    },

    async claimKeys(userId, keys) {
      const all = [...new Set(keys)].sort()
      return db.transaction(async (tx) => {
        const [alive] = await tx.select({ status: customers.status }).from(customers).where(eq(customers.userId, userId)).for('share')
        if (!alive || alive.status === 'deleting') return false
        const got = await tx.insert(customerUpdateKeys).values(all.map((key) => ({ userId, key, updateId: '' }))).onConflictDoNothing().returning({ key: customerUpdateKeys.key })
        if (got.length === all.length) return true
        if (got.length) await tx.delete(customerUpdateKeys).where(and(eq(customerUpdateKeys.userId, userId), inArray(customerUpdateKeys.key, got.map((g) => g.key))))
        return false
      })
    },

    async releaseKeys(userId, keys) {
      if (keys.length) await db.delete(customerUpdateKeys).where(and(eq(customerUpdateKeys.userId, userId), inArray(customerUpdateKeys.key, [...keys])))
    },

    async finishUpdate(id, status) {
      await db.transaction(async (tx) => {
        await tx.update(customerUpdates).set({ status, finishedAt: now() }).where(and(eq(customerUpdates.id, id), eq(customerUpdates.status, 'claimed')))
        if (status === 'failed') await tx.delete(customerUpdateKeys).where(eq(customerUpdateKeys.updateId, id))
      })
    },

    async listUpdates(userId, limit = 100) {
      const rows = await db.select().from(customerUpdates).where(and(eq(customerUpdates.userId, userId), inArray(customerUpdates.status, ['sent', 'kept']))).orderBy(desc(customerUpdates.at)).limit(limit)
      return rows.map(row)
    },

    async getUpdate(userId, id) {
      const [r] = await db.select().from(customerUpdates).where(and(eq(customerUpdates.userId, userId), eq(customerUpdates.id, id), inArray(customerUpdates.status, ['sent', 'kept'])))
      return r ? row(r) : null
    },

    async progressRecord(profileId) {
      const mine = eq(events.userId, profileId)
      const [reqs, marks, replies, forms, optOuts, scans, sites, packets, trouble] = await Promise.all([
        db
          .select({ ref: requests.ref, brokerId: requests.brokerId, state: requests.state, channel: requests.channel, sentAt: requests.sentAt, dueAt: requests.dueAt, closedAt: requests.closedAt, stuckReason: requests.stuckReason, updatedAt: requests.updatedAt })
          .from(requests)
          .where(eq(requests.userId, profileId))
          .orderBy(asc(requests.brokerId)),
        db.select({ id: events.id, ref: events.ref, kind: events.kind, data: events.data, at: events.at }).from(events).where(and(mine, inArray(events.kind, ['letter_sent', 'letter_delivered', 'ps_listing_reappeared', 'ps_listing_removed']))).orderBy(asc(events.at)),
        db
          .select({ id: messages.id, ref: messages.ref, at: messages.at, handledAt: messages.handledAt, kind: messages.classifiedAs })
          .from(messages)
          // Not one waiting for the operator to approve its sender (held), and not one that failed the check.
          .where(and(eq(messages.userId, profileId), eq(messages.direction, 'in'), eq(messages.authentic, true), isNotNull(messages.ref), isNotNull(messages.classifiedAs), sql`${messages.heldAt} is null`))
          .orderBy(asc(messages.at)),
        db.select({ id: formRuns.id, ref: formRuns.ref, at: formRuns.at }).from(formRuns).where(and(eq(formRuns.userId, profileId), eq(formRuns.outcome, 'submitted'), eq(formRuns.kind, 'form'))).orderBy(asc(formRuns.at)),
        db.select({ listingId: peopleSearchOptOuts.listingId, at: peopleSearchOptOuts.at }).from(peopleSearchOptOuts).where(and(eq(peopleSearchOptOuts.userId, profileId), eq(peopleSearchOptOuts.kind, 'opt_out'), eq(peopleSearchOptOuts.outcome, 'submitted'), eq(peopleSearchOptOuts.dryRun, false))).orderBy(asc(peopleSearchOptOuts.at)),
        db.select().from(peopleSearchScans).where(eq(peopleSearchScans.userId, profileId)).orderBy(asc(peopleSearchScans.startedAt)),
        db.select({ siteId: peopleSearchResults.siteId, scanId: peopleSearchResults.scanId, outcome: peopleSearchResults.outcome, why: peopleSearchResults.why, at: peopleSearchResults.at }).from(peopleSearchResults).where(eq(peopleSearchResults.userId, profileId)).orderBy(asc(peopleSearchResults.at)),
        db.select({ id: complaints.id, status: complaints.status, refs: complaints.refs, filedAt: complaints.filedAt }).from(complaints).where(eq(complaints.userId, profileId)),
        db.select({ kind: events.kind, at: sql<string>`max(${events.at})` }).from(events).where(and(mine, inArray(events.kind, ['spend_cap', 'browser_outage']))).groupBy(events.kind),
      ])
      const last = (kind: string) => {
        const r = trouble.find((t) => t.kind === kind)
        return r ? Number(r.at) : null
      }
      const of = (kind: string) => marks.filter((m) => m.kind === kind)
      // The first letter's event carries no kind of its own (agent tools.ts); every later one does.
      const letters: ProgressRecord['letters'] = of('letter_sent').flatMap((m) => (m.ref ? [{ ref: m.ref, at: m.at, letter: (open(m.data).letter as LetterKind | undefined) ?? 'request' }] : []))
      const later = letters.filter((l) => l.letter !== 'request')
      if (later.length) {
        const out = await db
          .select({ id: messages.id, ref: messages.ref, at: messages.at })
          .from(messages)
          .where(and(eq(messages.userId, profileId), eq(messages.direction, 'out'), inArray(messages.ref, [...new Set(later.map((l) => l.ref))])))
          .orderBy(desc(messages.at))
        // The message is stored right before its event.
        for (const l of later) {
          const id = out.find((m) => m.ref === l.ref && m.at <= l.at)?.id
          if (id) l.id = id
        }
      }
      return {
        requests: reqs.map((r) => ({ ...r, state: r.state as RequestState, stuckReason: r.stuckReason as StuckReason | null })),
        letters,
        delivered: of('letter_delivered').flatMap((m) => (m.ref ? [{ ref: m.ref, at: m.at }] : [])),
        checkedGone: of('ps_listing_removed').map((m) => ({ listingId: String(open(m.data).listingId ?? ''), at: m.at })),
        back: of('ps_listing_reappeared').map((m) => ({ id: m.id, listingId: String(open(m.data).listingId ?? ''), at: m.at })),
        replies: replies.map((r) => ({ id: r.id, ref: r.ref!, at: r.handledAt ?? r.at, receivedAt: r.at, kind: r.kind as ReplyKind })),
        forms,
        optOuts,
        scans: scans.map((s) => ({ id: s.id, trigger: s.trigger, status: s.status, sitesTotal: s.sitesTotal, sitesSearched: s.sitesSearched, startedAt: s.startedAt, finishedAt: s.finishedAt })),
        sites,
        complaints: packets.map((p) => ({ id: p.id, status: p.status, companies: p.refs.length, filedAt: p.filedAt })),
        trouble: { limit: last('spend_cap'), browser: last('browser_outage') },
      }
    },

    async deleteUpdates(tx, userId) {
      await tx.delete(customerUpdateKeys).where(eq(customerUpdateKeys.userId, userId))
      const updates = (await tx.delete(customerUpdates).where(eq(customerUpdates.userId, userId)).returning({ id: customerUpdates.id })).length
      // A dependent's id in the messages of whoever manages them: only counts and refs stood under it. All of it goes.
      await tx.update(customerUpdates).set({ told: sql`${customerUpdates.told} #- array['profiles', ${userId}]` }).where(sql`${customerUpdates.told}->'profiles' ? ${userId}`)
      return { updates }
    },
  }
}
