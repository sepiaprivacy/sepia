// What "your account" needs beyond the agent's store: the authorization's history, removing an email address,
// notice choices, signed-in devices, a managed adult's private view link, removed dependents, and the sweep that
// clears rows a job wrote under a profile after that profile was deleted. Rows only; the API decides who may do what.

import { and, asc, desc, eq, getTableName, isNotNull, lt, ne, sql } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { UpdatePace } from '@sepia/contracts'
import type { JurisdictionId } from '@sepia/core'
import type { Db } from './client.ts'
import type { Cipher } from './crypto.ts'
import { toAttempt, type AttemptRecord } from './people-search.ts'
import { account, session, user } from './auth-schema.ts'
import { askDismissals, authorizationRecords, caseFactLinks, caseFacts, caseIntents, caseSubmissions, customers, customerUpdateKeys, customerUpdates, events, formRuns, householdMembers, messages, newsReads, peopleSearchAttempts, peopleSearchListings, peopleSearchOptOuts, peopleSearchProfiles, peopleSearchResults, peopleSearchScans, peopleSearchSightings, profileViewLinks, pushTokens, requests, tasks } from './schema.ts'

export interface AuthorizationRecord {
  id: string
  kind: 'signed' | 'superseded' | 'revoked'
  version: string
  text: string | null
  textHash: string | null
  signedName: string | null
  onBehalfOf: string | null
  signedByUserId: string | null
  relationship: 'child' | 'managed_adult' | null
  ip: string | null
  userAgent: string | null
  at: number
}

export type AuthorizationRecordInput = Partial<Omit<AuthorizationRecord, 'id' | 'kind' | 'version' | 'at'>> & Pick<AuthorizationRecord, 'kind' | 'version'>

export interface NoticeState {
  emailOff?: boolean
  digestAt?: number
  needsYouAt?: number
  firstDeletionAt?: number
  /** What the last weekly summary said, so an unchanged week sends nothing. Counts only. */
  digestKey?: string
  /** How many notices went to this login in a calendar month (UTC), for the monthly ceilings: progress and security apart. */
  sentMonth?: string
  sentCount?: number
  securityCount?: number
  /** How often to write (contracts UPDATE_PACES). Absent: the right pace. `emailOff` wins over it. */
  pace?: UpdatePace
  /** Neutral subject, no logo, no numbers, no alerts. */
  discreet?: boolean
  /** Alerts on the phone about results: only when the person asked for them. */
  pushResults?: boolean
  /** Alerts on the phone when something needs the person. Absent: on. */
  pushNeedsYou?: boolean
  /** On a profile's own row: when its progress page was last marked as read. Written by older releases; `news_reads` holds it per login now. */
  progressSeenAt?: number
  /** Our email does not reach the sign-in address any more, and why. Cleared when the person changes a choice here. null: it does. */
  trouble?: { at: number; why: 'bounced' | 'complaint' } | null
}

export interface SessionRecord {
  id: string
  token: string
  createdAt: number
  ip: string | null
  userAgent: string | null
}

export interface ViewLinkRecord {
  profileId: string
  createdBy: string
  createdAt: number
  expiresAt: number
  lastViewedAt: number | null
  stoppedAt: number | null
}

export interface AccountStore {
  addAuthorizationRecord(userId: string, r: AuthorizationRecordInput): Promise<void>
  /** Oldest first. */
  listAuthorizationRecords(userId: string): Promise<AuthorizationRecord[]>
  /** Takes an address off the profile, confirmed or not. Returns false when it was not there. */
  removeKnownEmail(userId: string, address: string): Promise<boolean>
  /** Adds an address as confirmed without a link: only for an address already proven (the sign-in email). */
  addVerifiedEmail(userId: string, address: string): Promise<void>
  getNoticeState(userId: string): Promise<NoticeState>
  /** Merged into what is stored: fields left out keep their value. */
  setNoticeState(userId: string, patch: NoticeState): Promise<void>
  /** Unsent requests follow the person to a new place: their law is the one where they live when the letter goes. */
  redraftRequests(userId: string, jurisdiction: JurisdictionId): Promise<number>
  /** Events with their stored detail, oldest first (export). */
  listEventsWithData(userId: string): Promise<{ at: number; actor: string; kind: string; ref: string | null; summary: string; data: unknown }[]>
  getMessageRow(userId: string, id: string): Promise<{ id: string } | null>
  /** Profiles that finished setup and are not paused: the people a progress summary may be about. */
  listActiveProfiles(): Promise<{ userId: string; firstLettersApprovedAt: number | null }[]>
  /** Everything Sepia holds about the login itself (export): never tokens or secrets. */
  getLoginRecord(userId: string): Promise<{ email: string; name: string | null; image: string | null; createdAt: number; signInMethods: string[] } | null>
  /** Every scan and every site result of a profile, oldest first (export). */
  listScanHistory(userId: string): Promise<{
    scans: { id: string; trigger: string; mode: string; status: string; sitesTotal: number; sitesSearched: number; startedAt: number; finishedAt: number | null }[]
    results: { id: string; scanId: string; siteId: string; outcome: string; why: string | null; candidates: number; notes: string; finalUrl: string | null; screenshotKey: string | null; at: number }[]
    /** Every search ever run on a site, oldest first. */
    attempts: AttemptRecord[]
  }>
  // signed-in devices (Better Auth's session table)
  listSessions(userId: string): Promise<SessionRecord[]>
  /** Ends every session of the login but the one with `keepToken`. Returns how many ended. */
  deleteOtherSessions(userId: string, keepToken: string): Promise<number>
  // removed dependents
  /** True for a dependent removed from its household whose data is still held. */
  isRemovedDependent(profileId: string): Promise<boolean>
  restoreDependent(householdId: string, profileId: string): Promise<boolean>
  /** Dependents removed before `before` and never restored or deleted: due for automatic deletion. */
  removedDependentsBefore(before: number): Promise<{ profileId: string; householdId: string; removedAt: number }[]>
  // a managed adult's private view
  createViewLink(l: { tokenHash: string; profileId: string; createdBy: string; expiresAt: number }): Promise<void>
  getViewLink(tokenHash: string): Promise<ViewLinkRecord | null>
  touchViewLink(tokenHash: string, patch: { viewed?: boolean; stopped?: boolean }): Promise<void>
  /**
   * Rows a still-running job wrote under a profile after that profile was deleted (no customers row any more).
   * Deletes them and returns the profile ids they were under, so their files can be deleted too.
   */
  sweepOrphans(): Promise<{ profileIds: string[]; rows: number }>
  /** Part of profile deletion (same transaction). */
  deleteAccountRows(tx: Pick<Db, 'delete'>, userId: string): Promise<Record<string, number>>
}

/** Every table keyed by a profile id whose rows mean nothing without the profile. */
const ORPHAN_TABLES = [requests, messages, formRuns, tasks, events, pushTokens, peopleSearchProfiles, peopleSearchScans, peopleSearchAttempts, peopleSearchResults, peopleSearchListings, peopleSearchOptOuts, authorizationRecords, profileViewLinks, customerUpdates, customerUpdateKeys, caseSubmissions, caseIntents, caseFactLinks, caseFacts, peopleSearchSightings, newsReads, askDismissals] as const

const newId = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, '')}`

export function createAccountStore(db: Db, cipher: Cipher, now: () => number): AccountStore {
  const enc = (v: string | null | undefined) => (v == null ? null : cipher.encrypt(v))
  const dec = (v: string | null | undefined) => (v == null ? null : cipher.decrypt(v))

  async function knownEmails(userId: string) {
    const [row] = await db.select({ knownEmails: customers.knownEmails }).from(customers).where(eq(customers.userId, userId))
    return row ? row.knownEmails : null
  }

  return {
    async addAuthorizationRecord(userId, r) {
      await db.insert(authorizationRecords).values({
        id: newId('auth'),
        userId,
        kind: r.kind,
        version: r.version,
        text: enc(r.text),
        textHash: r.textHash ?? null,
        signedName: enc(r.signedName),
        onBehalfOf: enc(r.onBehalfOf),
        signedByUserId: r.signedByUserId ?? null,
        relationship: r.relationship ?? null,
        ip: enc(r.ip),
        userAgent: enc(r.userAgent),
        at: now(),
      })
    },

    async listAuthorizationRecords(userId) {
      const rows = await db.select().from(authorizationRecords).where(eq(authorizationRecords.userId, userId)).orderBy(asc(authorizationRecords.at))
      return rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        version: r.version,
        text: dec(r.text),
        textHash: r.textHash,
        signedName: dec(r.signedName),
        onBehalfOf: dec(r.onBehalfOf),
        signedByUserId: r.signedByUserId,
        relationship: r.relationship ?? null,
        ip: dec(r.ip),
        userAgent: dec(r.userAgent),
        at: r.at,
      }))
    },

    async removeKnownEmail(userId, address) {
      const list = await knownEmails(userId)
      if (!list) return false
      const lower = address.trim().toLowerCase()
      const next = list.filter((e) => cipher.decrypt(e.address).toLowerCase() !== lower)
      if (next.length === list.length) return false
      await db.update(customers).set({ knownEmails: next }).where(eq(customers.userId, userId))
      return true
    },

    async addVerifiedEmail(userId, address) {
      const list = await knownEmails(userId)
      if (!list) throw new Error(`no customer ${userId}`)
      const lower = address.trim().toLowerCase()
      const rest = list.filter((e) => cipher.decrypt(e.address).toLowerCase() !== lower)
      await db
        .update(customers)
        .set({ knownEmails: [...rest, { address: cipher.encrypt(lower), verifiedAt: now() }] })
        .where(eq(customers.userId, userId))
    },

    async getNoticeState(userId) {
      const [row] = await db.select({ n: customers.notifications }).from(customers).where(eq(customers.userId, userId))
      return row?.n ?? {}
    },

    async setNoticeState(userId, patch) {
      // One statement, so two notices recorded at the same moment do not overwrite each other.
      await db
        .update(customers)
        .set({ notifications: sql`coalesce(${customers.notifications}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb` })
        .where(eq(customers.userId, userId))
    },

    async redraftRequests(userId, jurisdiction) {
      const rows = await db
        .update(requests)
        .set({ jurisdiction, updatedAt: now() })
        .where(and(eq(requests.userId, userId), eq(requests.state, 'draft'), ne(requests.jurisdiction, jurisdiction)))
        .returning({ ref: requests.ref })
      return rows.length
    },

    async listEventsWithData(userId) {
      const rows = await db.select().from(events).where(eq(events.userId, userId)).orderBy(asc(events.at))
      // The summary and the detail are encrypted at rest (store.ts addEvent); the detail is JSON under the same key.
      const open = (stored: unknown): unknown => (typeof stored === 'string' ? JSON.parse(cipher.decrypt(stored)) : (stored ?? null))
      return rows.map((r) => ({ at: r.at, actor: r.actor, kind: r.kind, ref: r.ref, summary: cipher.decrypt(r.summary), data: open(r.data) }))
    },

    async getMessageRow(userId, id) {
      const [row] = await db.select({ id: messages.id }).from(messages).where(and(eq(messages.userId, userId), eq(messages.id, id)))
      return row ?? null
    },

    async listActiveProfiles() {
      return db
        .select({ userId: customers.userId, firstLettersApprovedAt: customers.firstLettersApprovedAt })
        .from(customers)
        .where(and(ne(customers.status, 'paused'), isNotNull(customers.legalName)))
    },

    async getLoginRecord(userId) {
      const [u] = await db.select().from(user).where(eq(user.id, userId))
      if (!u) return null
      const linked = await db.select({ providerId: account.providerId }).from(account).where(eq(account.userId, userId))
      return { email: u.email, name: u.name || null, image: u.image ?? null, createdAt: u.createdAt.getTime(), signInMethods: ['email link', ...new Set(linked.map((a) => a.providerId))] }
    },

    async listScanHistory(userId) {
      const [scans, results, attempts] = await Promise.all([
        db.select().from(peopleSearchScans).where(eq(peopleSearchScans.userId, userId)).orderBy(asc(peopleSearchScans.startedAt)),
        db.select().from(peopleSearchResults).where(eq(peopleSearchResults.userId, userId)).orderBy(asc(peopleSearchResults.at)),
        db.select().from(peopleSearchAttempts).where(eq(peopleSearchAttempts.userId, userId)).orderBy(asc(peopleSearchAttempts.seq)),
      ])
      return {
        scans: scans.map((r) => ({ id: r.id, trigger: r.trigger, mode: r.mode, status: r.status, sitesTotal: r.sitesTotal, sitesSearched: r.sitesSearched, startedAt: r.startedAt, finishedAt: r.finishedAt })),
        results: results.map((r) => ({ id: r.id, scanId: r.scanId, siteId: r.siteId, outcome: r.outcome, why: r.why, candidates: r.candidates, notes: cipher.decrypt(r.notes), finalUrl: dec(r.finalUrl), screenshotKey: r.screenshotKey, at: r.at })),
        attempts: attempts.map((r) => toAttempt(r, cipher)),
      }
    },

    async listSessions(userId) {
      const rows = await db.select().from(session).where(eq(session.userId, userId)).orderBy(desc(session.createdAt))
      const t = now()
      return rows.filter((r) => r.expiresAt.getTime() > t).map((r) => ({ id: r.id, token: r.token, createdAt: r.createdAt.getTime(), ip: r.ipAddress, userAgent: r.userAgent }))
    },

    async deleteOtherSessions(userId, keepToken) {
      const rows = await db.delete(session).where(and(eq(session.userId, userId), ne(session.token, keepToken))).returning({ id: session.id })
      return rows.length
    },

    async isRemovedDependent(profileId) {
      const [row] = await db.select({ id: householdMembers.profileId }).from(householdMembers).where(and(eq(householdMembers.profileId, profileId), eq(householdMembers.kind, 'dependent'), isNotNull(householdMembers.removedAt)))
      return !!row
    },

    async restoreDependent(householdId, profileId) {
      const rows = await db
        .update(householdMembers)
        .set({ removedAt: null })
        .where(and(eq(householdMembers.householdId, householdId), eq(householdMembers.profileId, profileId), eq(householdMembers.kind, 'dependent'), isNotNull(householdMembers.removedAt)))
        .returning({ id: householdMembers.profileId })
      return rows.length > 0
    },

    async removedDependentsBefore(before) {
      const rows = await db
        .select({ profileId: householdMembers.profileId, householdId: householdMembers.householdId, removedAt: householdMembers.removedAt })
        .from(householdMembers)
        .where(and(eq(householdMembers.kind, 'dependent'), isNotNull(householdMembers.removedAt), lt(householdMembers.removedAt, before)))
      return rows.map((r) => ({ profileId: r.profileId, householdId: r.householdId, removedAt: r.removedAt! }))
    },

    async createViewLink(l) {
      // One link per person at a time: a new one replaces the old.
      await db.delete(profileViewLinks).where(eq(profileViewLinks.userId, l.profileId))
      await db.insert(profileViewLinks).values({ tokenHash: l.tokenHash, userId: l.profileId, createdBy: l.createdBy, createdAt: now(), expiresAt: l.expiresAt })
    },

    async getViewLink(tokenHash) {
      if (!tokenHash) return null
      const [r] = await db.select().from(profileViewLinks).where(eq(profileViewLinks.tokenHash, tokenHash))
      if (!r || r.expiresAt < now()) return null
      return { profileId: r.userId, createdBy: r.createdBy, createdAt: r.createdAt, expiresAt: r.expiresAt, lastViewedAt: r.lastViewedAt, stoppedAt: r.stoppedAt }
    },

    async touchViewLink(tokenHash, patch) {
      const t = now()
      const set: Partial<typeof profileViewLinks.$inferInsert> = {}
      if (patch.viewed) set.lastViewedAt = t
      if (patch.stopped) set.stoppedAt = t
      if (Object.keys(set).length) await db.update(profileViewLinks).set(set).where(eq(profileViewLinks.tokenHash, tokenHash))
    },

    async sweepOrphans() {
      const ids = new Set<string>()
      let rows = 0
      for (const t of ORPHAN_TABLES) {
        const name = sql.identifier(getTableName(t))
        const gone = await db.execute<{ user_id: string }>(sql`delete from ${name} t where not exists (select 1 from customers c where c.user_id = t.user_id) returning t.user_id`)
        for (const g of gone) {
          rows++
          ids.add(g.user_id)
        }
      }
      return { profileIds: [...ids], rows }
    },

    async deleteAccountRows(tx, userId) {
      return {
        authorizationRecords: (await tx.delete(authorizationRecords).where(eq(authorizationRecords.userId, userId)).returning({ k: authorizationRecords.id })).length,
        viewLinks: (await tx.delete(profileViewLinks).where(eq(profileViewLinks.userId, userId)).returning({ k: profileViewLinks.tokenHash })).length,
      }
    },
  }
}
