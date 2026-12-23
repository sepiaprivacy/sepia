// Rows the letters pipeline needs beyond requests and messages: sender domains waiting for the operator, replies held
// until a domain is approved, regulator complaint packets, and the mail that was set aside. No policy here: what is
// held, what a packet contains and who may approve are decided in @sepia/core and apps/api.

import { and, asc, desc, eq, gte, isNotNull, sql } from 'drizzle-orm'
import type { ReplyKind } from '@sepia/core'
import type { Db } from './client.ts'
import type { Cipher } from './crypto.ts'
import { complaints, messages, requests, senderDomains } from './schema.ts'

export interface SenderDomainRecord {
  brokerId: string
  domain: string
  status: 'pending' | 'approved' | 'rejected'
  mails: number
  links: number
  firstSeenAt: number
  lastSeenAt: number
  decidedAt: number | null
}

/** A reply that was read and classified but not applied, because its sender's domain is not approved yet. */
export interface HeldMessage {
  userId: string
  id: string
  ref: string
  from: string
  kind: ReplyKind
  quote: string
  heldAt: number
}

export interface ComplaintRecord {
  id: string
  userId: string
  jurisdiction: string
  status: 'ready' | 'filed' | 'resolved'
  refs: string[]
  document: string
  taskId: string | null
  snoozedUntil: number | null
  createdAt: number
  updatedAt: number
  filedAt: number | null
}

export interface LettersStore {
  // sender domains (over all customers; no customer is named)
  /** A broker was seen answering from, or linking to, a domain not on its list. Counted; a decision is never changed here. */
  noteSenderDomain(brokerId: string, domain: string, seen: 'mail' | 'link'): Promise<void>
  /** Approved extra domains per broker: they count as the broker's own for mail and for links. */
  approvedDomains(): Promise<Map<string, string[]>>
  listSenderDomains(status?: SenderDomainRecord['status']): Promise<SenderDomainRecord[]>
  /** The operator's decision. Returns null when that pair was never seen. */
  decideSenderDomain(brokerId: string, domain: string, status: 'approved' | 'rejected'): Promise<SenderDomainRecord | null>

  // held replies
  /** Record what a provisional reply says without applying it: it leaves the agent's inbox and waits for the operator. */
  holdMessage(userId: string, messageId: string, kind: ReplyKind, quote: string): Promise<void>
  /** Held replies about this broker from this domain (or its subdomains), over all customers, oldest first. */
  heldMessages(brokerId: string, domain: string): Promise<HeldMessage[]>
  /** The held reply was applied (or dropped): it is no longer waiting. */
  releaseHeld(userId: string, messageId: string): Promise<void>
  /** References of this profile's requests that have a reply waiting for the operator's decision on its sender. */
  heldRefs(userId: string): Promise<Set<string>>

  // mail set aside
  /** Mail that did not pass the sender check, newest first. For reading: the newest `limit` only. */
  setAsideMail(userId: string, limit?: number): Promise<{ id: string; at: number; from: string; subject: string; text: string; reason: string; ref: string | null }[]>
  /**
   * Ids of the messages that name this request, failed the sender check and were set aside at or after `since`,
   * oldest first. No limit: a card's answer must find its message however much junk has arrived since.
   */
  setAsideFor(userId: string, ref: string, since: number): Promise<string[]>
  /** The person vouches for a set-aside message that names one of their requests: it goes back to the agent's inbox. */
  vouchForMessage(userId: string, messageId: string): Promise<{ ref: string } | null>

  // complaint packets
  listComplaints(userId: string): Promise<ComplaintRecord[]>
  getComplaint(userId: string, id: string): Promise<ComplaintRecord | null>
  complaintForTask(userId: string, taskId: string): Promise<ComplaintRecord | null>
  saveComplaint(c: ComplaintRecord): Promise<void>
}

/** The domain of a sender (`Name <a@b.example>` or `a@b.example`), lower case; '' when there is none. */
export const senderDomain = (from: string) => (from.split('@')[1] ?? '').replace(/[>\s].*$/, '').toLowerCase()

/** `auth_reason` once the person vouched for a message that failed the sender check. */
export const VOUCHED = 'customer_vouched'

export function createLettersStore(db: Db, cipher: Cipher, now: () => number): LettersStore {
  const toDomain = (row: typeof senderDomains.$inferSelect): SenderDomainRecord => ({ ...row })
  const toComplaint = (row: typeof complaints.$inferSelect): ComplaintRecord => ({ ...row, document: cipher.decrypt(row.document) })
  const clean = (domain: string) => domain.trim().toLowerCase().replace(/^\.+|\.+$/g, '')

  return {
    async noteSenderDomain(brokerId, domain, seen) {
      const d = clean(domain)
      if (!d) return
      const at = now()
      const bump = seen === 'mail' ? { mails: sql`${senderDomains.mails} + 1` } : { links: sql`${senderDomains.links} + 1` }
      await db
        .insert(senderDomains)
        .values({ brokerId, domain: d, mails: seen === 'mail' ? 1 : 0, links: seen === 'link' ? 1 : 0, firstSeenAt: at, lastSeenAt: at })
        .onConflictDoUpdate({ target: [senderDomains.brokerId, senderDomains.domain], set: { ...bump, lastSeenAt: at } })
    },

    async approvedDomains() {
      const rows = await db.select({ brokerId: senderDomains.brokerId, domain: senderDomains.domain }).from(senderDomains).where(eq(senderDomains.status, 'approved'))
      const map = new Map<string, string[]>()
      for (const r of rows) map.set(r.brokerId, [...(map.get(r.brokerId) ?? []), r.domain])
      return map
    },

    async listSenderDomains(status) {
      const rows = await db
        .select()
        .from(senderDomains)
        .where(status ? eq(senderDomains.status, status) : undefined)
        .orderBy(desc(sql`${senderDomains.mails} + ${senderDomains.links}`), asc(senderDomains.brokerId))
      return rows.map(toDomain)
    },

    async decideSenderDomain(brokerId, domain, status) {
      const [row] = await db
        .update(senderDomains)
        .set({ status, decidedAt: now() })
        .where(and(eq(senderDomains.brokerId, brokerId), eq(senderDomains.domain, clean(domain))))
        .returning()
      return row ? toDomain(row) : null
    },

    async holdMessage(userId, messageId, kind, quote) {
      const at = now()
      await db
        .update(messages)
        .set({ classifiedAs: kind, quote: cipher.encrypt(quote), heldAt: at, handledAt: at })
        .where(and(eq(messages.userId, userId), eq(messages.id, messageId)))
    },

    async heldMessages(brokerId, domain) {
      const d = clean(domain)
      // The sender's address is encrypted at rest, so its domain is compared here, not in SQL. Held replies are few.
      const rows = await db
        .select({ userId: messages.userId, id: messages.id, ref: messages.ref, from: messages.fromAddr, kind: messages.classifiedAs, quote: messages.quote, heldAt: messages.heldAt })
        .from(messages)
        .innerJoin(requests, and(eq(requests.ref, messages.ref), eq(requests.userId, messages.userId)))
        .where(and(isNotNull(messages.heldAt), eq(messages.direction, 'in'), eq(requests.brokerId, brokerId)))
        .orderBy(asc(messages.at))
      return rows.flatMap((r) => {
        const from = cipher.decrypt(r.from)
        const host = senderDomain(from)
        if (!r.ref || !r.kind || r.heldAt == null || (host !== d && !host.endsWith('.' + d))) return []
        return [{ userId: r.userId, id: r.id, ref: r.ref, from, kind: r.kind as ReplyKind, quote: r.quote ? cipher.decrypt(r.quote) : '', heldAt: r.heldAt }]
      })
    },

    async releaseHeld(userId, messageId) {
      await db.update(messages).set({ heldAt: null }).where(and(eq(messages.userId, userId), eq(messages.id, messageId)))
    },

    async heldRefs(userId) {
      const rows = await db.selectDistinct({ ref: messages.ref }).from(messages).where(and(eq(messages.userId, userId), eq(messages.direction, 'in'), isNotNull(messages.heldAt), isNotNull(messages.ref)))
      return new Set(rows.map((r) => r.ref!))
    },

    async setAsideMail(userId, limit = 100) {
      const rows = await db
        .select()
        .from(messages)
        .where(and(eq(messages.userId, userId), eq(messages.direction, 'in'), eq(messages.authentic, false)))
        .orderBy(desc(messages.at))
        .limit(limit)
      return rows.map((r) => ({ id: r.id, at: r.at, from: cipher.decrypt(r.fromAddr), subject: cipher.decrypt(r.subject), text: cipher.decrypt(r.text), reason: r.authReason ?? 'unverified', ref: r.ref }))
    },

    async setAsideFor(userId, ref, since) {
      const rows = await db
        .select({ id: messages.id })
        .from(messages)
        .where(and(eq(messages.userId, userId), eq(messages.ref, ref), eq(messages.direction, 'in'), eq(messages.authentic, false), gte(messages.handledAt, since)))
        .orderBy(asc(messages.at))
      return rows.map((r) => r.id)
    },

    async vouchForMessage(userId, messageId) {
      const [row] = await db
        .update(messages)
        .set({ authentic: true, authReason: VOUCHED, handledAt: null, classifiedAs: null, quote: null })
        .where(and(eq(messages.userId, userId), eq(messages.id, messageId), eq(messages.direction, 'in'), eq(messages.authentic, false), isNotNull(messages.ref)))
        .returning({ ref: messages.ref })
      return row?.ref ? { ref: row.ref } : null
    },

    async listComplaints(userId) {
      const rows = await db.select().from(complaints).where(eq(complaints.userId, userId)).orderBy(desc(complaints.createdAt))
      return rows.map(toComplaint)
    },

    async getComplaint(userId, id) {
      const [row] = await db.select().from(complaints).where(and(eq(complaints.userId, userId), eq(complaints.id, id)))
      return row ? toComplaint(row) : null
    },

    async complaintForTask(userId, taskId) {
      const [row] = await db.select().from(complaints).where(and(eq(complaints.userId, userId), eq(complaints.taskId, taskId)))
      return row ? toComplaint(row) : null
    },

    async saveComplaint(c) {
      const values = { ...c, document: cipher.encrypt(c.document) }
      const { id: _id, userId: _userId, createdAt: _createdAt, ...set } = values
      await db.insert(complaints).values(values).onConflictDoUpdate({ target: complaints.id, set, setWhere: eq(complaints.userId, c.userId) })
    },
  }
}

