// The Postgres implementation of the contracts `Store` (what the agent may read and change), plus the extra queries
// the API needs (`AppStore`). PII is encrypted on the way in and decrypted on the way out, so callers only ever see
// plaintext. Wake-ups are delegated to an injected scheduler (pg-boss in the API), so this package has no job queue.

import { randomBytes, randomUUID } from 'node:crypto'
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm'
import type { ActivityItem, AgentTrigger, FillProof, FillResult, InboundMail, OutboundMail, PeopleSearchMode, Store, Task } from '@sepia/contracts'
import { createPeopleSearchStore, type PeopleSearchStore } from './people-search.ts'
import { limitAfterChange, oneFullStop, sharedLimitUsd, type JurisdictionId, type Profile, type ReplyKind, type Request, type StuckReason } from '@sepia/core'
import type { Db } from './client.ts'
import type { Cipher } from './crypto.ts'
import { session, user, verification } from './auth-schema.ts'
import { createHouseholdStore, seatWorked, type HouseholdStore } from './households.ts'
import { createAccountStore, type AccountStore } from './account.ts'
import { createAccessCodeStore, type AccessCodeStore } from './access-codes.ts'
import { createBillingStore, type BillingStore } from './billing.ts'
import { createMarketingStore, type MarketingStore } from './marketing.ts'
import { createLettersStore, senderDomain, type LettersStore } from './letters.ts'
import { accessGrants, billingEvents, brokerStats, complaints, customers, deletionLog, entitlements, events, formRuns, heldTurns, householdMembers, households, mailboxTombstones, messages, pushTokens, requests, seatLog, spend, tasks, waitlist } from './schema.ts'
import { createSpendStore, DELETED_PROFILE, type SpendStore } from './spend.ts'
import { createHealthStore, type HealthStore } from './health.ts'
import { createWaitlistStore, type WaitlistStore } from './waitlist.ts'
import { createSignedInStore, type SignedInStore } from './signed-in.ts'
import { createUpdatesStore, type UpdatesStore } from './updates.ts'
import { createOpsStore, type OpsStore } from './ops.ts'
import { createCaseStore, lockCase, stopForConsent, type CaseStore } from './cases.ts'
import { createRetentionStore, type RetentionStore } from './retention.ts'
import { createBackfillStore, type BackfillStore } from './backfill.ts'
import { forgetPlaybookWitness } from './playbook.ts'

/** Where raw mail and screenshots go: a local folder in dev/self, S3 in cloud. Contents arrive already encrypted. */
export interface FileStore {
  put(key: string, data: Uint8Array): Promise<void>
  get(key: string): Promise<Buffer | null>
  /** Permanently delete one file (S3: every version of it). A missing file is not an error. */
  delete(key: string): Promise<void>
  /** Permanently delete every file whose key starts with `prefix` (S3: every version too). Returns how many. */
  deletePrefix(prefix: string): Promise<number>
}

/** What `deleteProfile` removed, by table (plus scrubbed references elsewhere). Counts only: nothing personal. */
export type DeletionCounts = Record<string, number>

export type WakeScheduler = (userId: string, at: number, trigger: AgentTrigger) => Promise<void>

export interface StoreOptions {
  cipher: Cipher
  /** Enqueues the delayed agent turn. The API passes pg-boss; without it `scheduleWake` throws. */
  scheduleWake?: WakeScheduler
  files?: FileStore
  /** Called after a task row is written (push notifications). Errors are swallowed. */
  onTaskCreated?: (userId: string, task: Task) => void | Promise<void>
  now?: () => number
  /** PEOPLE_SEARCH_MODE: the default when a profile has no operator override. Defaults to dry_run. */
  peopleSearchMode?: PeopleSearchMode
  /** BROWSER_STEP_COST_USD: dollars per model step, for a browser run that reports no cost of its own. Default 0.01. */
  browserStepUsd?: number
  /** False with `MODE=self`: the person acts for themselves, so work in their name needs no signature (cases.ts). Default true. */
  signatureNeeded?: boolean
  /**
   * The profile whose plan for several people pays for this one's AI work now, or null. Written on each spend row, so a household's
   * shared limit can be added up. Without it nobody shares one.
   */
  payerOf?: (profileId: string) => Promise<string | null>
}

/**
 * A write for a profile that is being deleted or is already gone. Work that was running when the person deleted their
 * account ends here: nothing new is stored under the id.
 */
export class ProfileGoneError extends Error {
  constructor() {
    super('This profile is being deleted or no longer exists; nothing was stored.')
  }
}

export interface KnownEmailRecord {
  address: string
  verifiedAt: number | null
  token?: string
  /** False: never listed in a letter to a broker (the sign-in address, unless the person chooses otherwise). */
  letters?: boolean
}

export interface Authorization {
  signedName: string
  signedAt: number
  ip: string | null
  userAgent: string | null
  version: string
  /** Dependents only: the guardian signs (signedName is the guardian's name) on behalf of this person. */
  onBehalfOf?: string
  signedByUserId?: string
  relationship?: 'child' | 'managed_adult'
  /** The exact text that was on screen when it was signed, and its sha256 (hex). */
  text?: string
  textHash?: string
}

export interface Customer {
  userId: string
  legalName: string | null
  jurisdiction: JurisdictionId | null
  city: string | null
  region: string | null
  country: string | null
  knownEmails: KnownEmailRecord[]
  mailbox: string | null
  status: 'onboarding' | 'active' | 'paused' | 'deleting'
  authorization: Authorization | null
  /** Set while the authorization is withdrawn. */
  authorizationRevokedAt: number | null
  /** Set when a managed adult stopped everything from their own page. Only they, or the operator, clear it. */
  stoppedByPersonAt: number | null
  firstLettersApprovedAt: number | null
  lastAgentRunAt: number | null
  nextAgentRunAt: number | null
  /** The login's time zone as its app reported it; null when it never did. */
  timeZone: string | null
  createdAt: number
}

export type CustomerPatch = Partial<Omit<Customer, 'userId' | 'createdAt' | 'knownEmails' | 'timeZone'>>

export interface StoredMessage {
  id: string
  ref: string | null
  direction: 'out' | 'in'
  messageId: string
  inReplyTo: string | null
  from: string
  to: string
  subject: string
  text: string
  spf: string | null
  dkim: string | null
  authentic: boolean | null
  authReason: string | null
  classifiedAs: ReplyKind | null
  quote: string | null
  rawKey: string | null
  handledAt: number | null
  /** Inbound: classified but waiting for the operator to approve the sender's domain. */
  heldAt: number | null
  /** Inbound: the Reply-To address, when the sender set one. */
  replyTo: string | null
  at: number
}

/**
 * Event kinds whose data names another profile (a guardian on a dependent's event, a dependent on a guardian's).
 * Account deletion opens these to remove the deleted id. An event that puts someone else's id in its data belongs here.
 */
export const PROFILE_LINK_EVENTS = ['dependent_added', 'dependent_created', 'dependent_removed', 'authorized'] as const

/** How many of the newest set-aside messages the operator's report counts by sender domain. */
const UNVERIFIED_SAMPLE = 20_000

/** `auth_reason` of mail that is signed and on our thread but from a sender not approved for the broker yet. */
export const PROVISIONAL = 'new_sender'

/** Failures in a row, over all customers, before a form or site is left alone, and for how long. */
const DEAD_END_FAILURES = 4
const DEAD_END_MS = 7 * 86_400_000

export interface RemovalHealth {
  /** `stuckWhy`: requests on the operator's list by reason. `formCostUsd`: model spend on this broker's form runs. */
  brokers: { brokerId: string; states: Record<string, number>; forms: Record<string, number>; mail: Record<string, number>; lastFormAt: number | null; stuckWhy?: Record<string, number>; formCostUsd?: number }[]
  /** Mail that did not pass the sender check, by sender domain and reason, over all customers (no addresses). */
  unverifiedMail: { domain: string; reason: string; n: number }[]
  /** People-search sites: opt-outs submitted, and searches or opt-outs that failed. */
  sites: { siteId: string; submitted: number; failed: number; captcha: number }[]
  /** Times in the last 14 days a profile's browser work failed many tries in a row because our own side was down. */
  outageAlerts?: number
  /** Profiles over their spend cap right now (asked for with `caps`, counted from the spend ledger): their AI work waits. */
  overCap?: number
  /** The same for plans for several people, at the limit those people share. */
  householdsOverCap?: number
}

/** The spend caps the agent enforces (SPEND_CAP_…), so the report can count who is over. */
export interface SpendCaps {
  monthUsd: number
  yearUsd: number
  /** What each person added to a plan adds to the limit its people share. */
  addedMonthUsd: number
  addedYearUsd: number
}

export interface StoredFormRun {
  id: string
  ref: string
  outcome: FillResult['outcome']
  model: string
  steps: number
  seconds: number
  finalUrl: string | null
  screenshotKey: string | null
  notes: string
  kind: 'form' | 'confirm'
  startUrl: string | null
  reason: string | null
  confirmation: string | null
  filled: string[]
  submitPressed: boolean
  missing: string[]
  costUsd: number | null
  /** Null on runs from before it was kept. */
  proof: FillProof | null
  at: number
}

/** One request the operator has to look at: which broker, why, since when, and the last run with its evidence. */
export interface StuckRequest {
  userId: string
  ref: string
  brokerId: string
  reason: string
  since: number
  lastRun: StoredFormRun | null
}

/** Every method taking `userId` takes a *profile id* (a login's own id, or a dependent's `prf_…` id). */
export interface AppStore extends Store, HouseholdStore, PeopleSearchStore, BillingStore, AccessCodeStore, MarketingStore, WaitlistStore, OpsStore, RetentionStore, BackfillStore, LettersStore, SpendStore, HealthStore, AccountStore, UpdatesStore, CaseStore, SignedInStore {
  readonly db: Db
  // users and customers
  /** Create the user, or give an existing one this email (self mode: the mailbox may be added later). */
  ensureUser(u: { id: string; email: string; name?: string | null }): Promise<void>
  getUser(id: string): Promise<{ id: string; email: string; name: string | null } | null>
  getCustomer(userId: string): Promise<Customer | null>
  ensureCustomer(userId: string): Promise<Customer>
  updateCustomer(userId: string, patch: CustomerPatch): Promise<Customer>
  findCustomerByMailbox(address: string): Promise<Customer | null>
  /** Customers the daily tick should wake: approved and not paused. */
  listActiveUserIds(): Promise<string[]>
  setAgentRun(userId: string, run: { lastRunAt?: number | null; nextRunAt?: number | null }): Promise<void>
  // known emails
  /** `letters: false` keeps a new address out of letters to brokers. An address already known keeps its setting. */
  addKnownEmail(userId: string, address: string, opts?: { letters?: boolean }): Promise<{ token: string | null; alreadyVerified: boolean }>
  /** Choose whether letters list this address. Returns false when the profile does not have it. */
  setEmailLetters(userId: string, address: string, letters: boolean): Promise<boolean>
  confirmEmailToken(token: string): Promise<{ userId: string; address: string } | null>
  // requests
  /** Insert requests that do not exist yet (by ref, or by user + broker). Returns how many were inserted. */
  seedRequests(userId: string, list: Request[]): Promise<number>
  /** Delete never-sent drafts for these brokers (after a move they no longer apply). Returns how many. */
  deleteDrafts(userId: string, brokerIds: string[]): Promise<number>
  // messages
  addInbound(userId: string, m: { mail: InboundMail; ref: string | null; authentic: boolean; reason?: string }): Promise<{ id: string; duplicate: boolean }>
  /** Oldest first, or with `newestFirst` the newest `limit` (the mailbox: a long history must not hide today's mail). */
  listMessages(userId: string, opts?: { ref?: string; limit?: number; newestFirst?: boolean }): Promise<StoredMessage[]>
  getMessage(userId: string, id: string): Promise<StoredMessage | null>
  /** The id of the newest stored mail that came in for a request (or a `ps-…` ref). Reads no message text. */
  latestInboundId(userId: string, ref: string): Promise<string | null>
  lastOutbound(userId: string, ref: string): Promise<StoredMessage | null>
  /** The addresses the letters of one request went to, by Message-ID (without its angle brackets), the first letter first. */
  letterAddresses(userId: string, ref: string): Promise<Map<string, string>>
  // form runs, tasks, events
  listFormRuns(userId: string, ref: string): Promise<StoredFormRun[]>
  /** Every web form run for a customer, oldest first (the agent's retry ladder). */
  formAttempts(userId: string): Promise<{ id: string; ref: string; outcome: FillResult['outcome']; at: number; kind: 'form' | 'confirm'; startUrl: string | null; finalUrl: string | null; submitPressed: boolean; missing: string[]; reason: string | null }[]>
  /**
   * This profile's latest browser runs in a row (forms, confirmation links, people-search opt-outs) that our own side
   * could not run. A job that merely hung (`abandoned`, `timeout_before_start`) is passed over: that is one page.
   */
  browserOutages(userId: string): Promise<{ outages: number; lastAt: number; busy?: boolean }>
  /** The operator's stuck list: every request in state `stuck`, oldest first, with its last run. */
  stuckRequests(): Promise<StuckRequest[]>
  /** How removal is going per broker, over all customers: counts and failures only, nobody's details. */
  removalHealth(caps?: SpendCaps): Promise<RemovalHealth>
  /**
   * Broker forms and people-search sites that fail for everyone right now, so each customer does not pay to find out
   * again. One is tried again once its last failure is a week old, and is back in use after one success.
   */
  deadEnds(at?: number): Promise<{ brokers: Set<string>; sites: Set<string> }>
  getFormRun(userId: string, id: string): Promise<StoredFormRun | null>
  listTasks(userId: string, status?: Task['status']): Promise<Task[]>
  /** Open tasks; the agent uses these so it never re-asks the customer about the same request. */
  openTasks(userId: string): Promise<Task[]>
  /** Record what the agent decided an inbound message means (accepts our row id or the RFC Message-ID). */
  classifyMessage(userId: string, messageId: string, kind: ReplyKind, quote: string): Promise<void>
  getTask(userId: string, id: string): Promise<Task | null>
  /**
   * Close an open task. Returns null when the task is unknown or already closed, so an answer posted twice is applied
   * once: whoever gets the task back applies it.
   */
  resolveTask(userId: string, id: string, answer: string | null, status?: 'done' | 'dismissed'): Promise<Task | null>
  /** A task with the answer the person gave, for the agent's next turn. */
  taskAnswer(userId: string, id: string): Promise<(Task & { answer: string | null }) | null>
  /** Rewrite an open card in place (the weekly complaint summary), without a new notification. */
  updateTask(userId: string, id: string, patch: { title?: string; body?: string }): Promise<void>
  /** When this kind of event was last written for the profile, and how many since `since`. */
  eventStats(userId: string, kind: string, since?: number): Promise<{ count: number; lastAt: number | null }>
  /** Profiles with an event of this kind between two times. */
  usersWithEvent(kind: string, from: number, to: number): Promise<string[]>
  listEvents(userId: string, opts?: { ref?: string; limit?: number }): Promise<ActivityItem[]>
  /** The data recorded with one event (decrypted), or null. It is not part of the activity feed. */
  eventData(userId: string, eventId: string): Promise<unknown>
  // push
  /** `sessionId`: the sign-in session registering the device (null where there is no sign-in: self mode). */
  addPushToken(userId: string, token: string, platform: string, sessionId?: string | null): Promise<void>
  /**
   * A profile's devices. A device stays until its sign-in signs out, someone else signs in on it, Expo reports it
   * gone or the profile is deleted. A session that merely ran out does not end it: the card a customer must answer
   * often comes weeks after they last opened the app.
   */
  listPushTokens(userId: string): Promise<{ token: string; platform: string }[]>
  /** Signing out: forget every device this sign-in session registered, for every profile. Returns how many. */
  removeSessionPushTokens(sessionId: string): Promise<number>
  /** One login's own phone (sign-out). */
  removePushToken(userId: string, token: string): Promise<void>
  /** Tokens Expo says are dead, wherever they are stored. Never called with a token a client sent. */
  removePushTokens(tokens: string[]): Promise<void>
  // files
  readFile(key: string): Promise<Buffer | null>
  /** Permanently delete one stored file (a screenshot the retention job no longer keeps). */
  deleteFile(key: string): Promise<void>
  /** Every form run of a profile, oldest first (export). */
  listAllFormRuns(userId: string): Promise<StoredFormRun[]>
  // deletion
  /** Permanently delete a profile's stored files (raw mail, screenshots). Returns how many. */
  deleteProfileFiles(userId: string): Promise<number>
  /**
   * Permanently delete every row of one profile, in one transaction: requests, messages, form runs, tasks, events,
   * push tokens, the customer row and its household membership; with `login`, also the Better Auth user (sessions and
   * accounts cascade) and pending magic links for its email. References to the id elsewhere are scrubbed. The mailbox
   * is tombstoned (HMAC only) for `tombstoneDays`, and a count-only row goes to deletion_log with a keyed hash of
   * the id (kept for the same `tombstoneDays`), so a restored backup can be cleaned of this profile again.
   */
  deleteProfile(userId: string, opts: { login: boolean; kind: 'account' | 'dependent'; tombstoneDays: number }): Promise<DeletionCounts>
  /** True while a deleted profile's mailbox is tombstoned: inbound to it is dropped, provisioning must not reuse it. */
  isMailboxTombstoned(address: string): Promise<boolean>
}

const id = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, '')}`
const opt = <T>(v: T | null | undefined): T | undefined => (v === null ? undefined : v)
const bare = (messageId: string) => messageId.trim().replace(/^<|>$/g, '')

/** References header from raw RFC 822 source (unfolded), for thread matching on stored inbound mail. */
export function referencesFromRaw(raw: string): string[] {
  const head = raw.split(/\r?\n\r?\n/, 1)[0] ?? ''
  const unfolded = head.replace(/\r?\n[ \t]+/g, ' ')
  const line = unfolded.split(/\r?\n/).find((l) => /^references:/i.test(l))
  if (!line) return []
  return line.slice(line.indexOf(':') + 1).match(/<[^>]+>/g) ?? []
}

export function createStore(db: Db, options: StoreOptions): AppStore {
  const { cipher } = options
  const now = options.now ?? Date.now
  const enc = (v: string | null | undefined) => (v == null ? null : cipher.encrypt(v))
  const dec = (v: string | null | undefined) => (v == null ? null : cipher.decrypt(v))
  // An event's data is stored as one encrypted JSON string inside the jsonb column, so no part of it (a quote from a
  // broker's reply, the customer's answer) is readable in the database. Rows written before this are plain objects.
  const sealData = (data: unknown) => (data == null ? null : cipher.encrypt(JSON.stringify(data)))
  const openData = (stored: unknown): unknown => (typeof stored === 'string' ? JSON.parse(cipher.decrypt(stored)) : stored)

  const toCustomer = (row: typeof customers.$inferSelect): Customer => ({
    userId: row.userId,
    legalName: dec(row.legalName),
    jurisdiction: row.jurisdiction as JurisdictionId | null,
    city: dec(row.city),
    region: dec(row.region),
    country: row.country,
    knownEmails: row.knownEmails.map((e) => ({ ...e, address: cipher.decrypt(e.address) })),
    mailbox: row.mailbox,
    status: row.status,
    authorization: row.authorization
      ? {
          ...row.authorization,
          signedName: cipher.decrypt(row.authorization.signedName),
          ip: dec(row.authorization.ip),
          userAgent: dec(row.authorization.userAgent),
          ...(row.authorization.onBehalfOf ? { onBehalfOf: cipher.decrypt(row.authorization.onBehalfOf) } : {}),
          ...(row.authorization.text ? { text: cipher.decrypt(row.authorization.text) } : {}),
        }
      : null,
    authorizationRevokedAt: row.authorizationRevokedAt,
    stoppedByPersonAt: row.stoppedByPersonAt,
    firstLettersApprovedAt: row.firstLettersApprovedAt,
    lastAgentRunAt: row.lastAgentRunAt,
    nextAgentRunAt: row.nextAgentRunAt,
    timeZone: row.timeZone,
    createdAt: row.createdAt,
  })

  const toRequest = (row: typeof requests.$inferSelect): Request => {
    const r: Request = {
      ref: row.ref,
      brokerId: row.brokerId,
      jurisdiction: row.jurisdiction as JurisdictionId,
      channel: row.channel as Request['channel'],
      state: row.state as Request['state'],
      escalation: Math.min(2, Math.max(0, row.escalation)) as Request['escalation'],
      refusals: row.refusals,
      answered: row.answered as ReplyKind[],
      deletionChased: row.deletionChased,
    }
    if (row.sentAt != null) r.sentAt = row.sentAt
    if (row.dueAt != null) r.dueAt = row.dueAt
    if (row.closedAt != null) r.closedAt = row.closedAt
    if (row.replyTo) r.replyTo = cipher.decrypt(row.replyTo)
    if (row.replyMessageId) r.replyMessageId = row.replyMessageId
    if (row.extendedUntil != null) r.extendedUntil = row.extendedUntil
    if (row.heldAt != null) r.heldAt = row.heldAt
    if (row.emailDead) r.emailDead = true
    if (row.deadAddress) r.deadAddress = cipher.decrypt(row.deadAddress)
    if (row.verify) r.verify = row.verify
    if (row.stuckReason != null) r.stuckReason = row.stuckReason as StuckReason
    if (row.retryFrom != null) r.retryFrom = row.retryFrom
    if (row.links?.length) r.links = row.links.map((l) => cipher.decrypt(l))
    return r
  }

  const requestValues = (userId: string, r: Request) => ({
    ref: r.ref,
    userId,
    brokerId: r.brokerId,
    jurisdiction: r.jurisdiction,
    channel: r.channel,
    state: r.state,
    escalation: r.escalation,
    refusals: r.refusals,
    answered: r.answered,
    deletionChased: r.deletionChased,
    sentAt: r.sentAt ?? null,
    dueAt: r.dueAt ?? null,
    closedAt: r.closedAt ?? null,
    // The address a broker asked to be answered at: encrypted like the addresses on its mail.
    replyTo: enc(r.replyTo),
    replyMessageId: r.replyMessageId ?? null,
    extendedUntil: r.extendedUntil ?? null,
    heldAt: r.heldAt ?? null,
    emailDead: r.emailDead ?? false,
    deadAddress: enc(r.deadAddress),
    verify: r.verify ?? null,
    stuckReason: r.stuckReason ?? null,
    retryFrom: r.retryFrom ?? null,
    links: r.links?.length ? r.links.map((l) => cipher.encrypt(l)) : null,
    updatedAt: now(),
  })

  const toMessage = (row: typeof messages.$inferSelect): StoredMessage => ({
    id: row.id,
    ref: row.ref,
    direction: row.direction,
    messageId: row.messageId,
    inReplyTo: row.inReplyTo,
    from: cipher.decrypt(row.fromAddr),
    to: cipher.decrypt(row.toAddr),
    subject: cipher.decrypt(row.subject),
    text: cipher.decrypt(row.text),
    spf: row.spf,
    dkim: row.dkim,
    authentic: row.authentic,
    authReason: row.authReason,
    classifiedAs: row.classifiedAs as ReplyKind | null,
    quote: dec(row.quote),
    rawKey: row.rawKey,
    handledAt: row.handledAt,
    heldAt: row.heldAt,
    replyTo: dec(row.replyTo),
    at: row.at,
  })

  const toTask = (row: typeof tasks.$inferSelect): Task => ({
    id: row.id,
    ref: row.ref,
    kind: row.kind as Task['kind'],
    title: cipher.decrypt(row.title),
    body: cipher.decrypt(row.body),
    options: row.options,
    status: row.status,
    createdAt: row.createdAt,
    messageId: row.messageId,
  })

  const toFormRun = (row: typeof formRuns.$inferSelect): StoredFormRun => ({
    id: row.id,
    ref: row.ref,
    outcome: row.outcome as StoredFormRun['outcome'],
    model: row.model,
    steps: row.steps,
    seconds: row.seconds,
    finalUrl: dec(row.finalUrl),
    screenshotKey: row.screenshotKey,
    notes: cipher.decrypt(row.notes),
    kind: row.kind === 'confirm' ? 'confirm' : 'form',
    startUrl: dec(row.startUrl),
    reason: row.reason,
    confirmation: dec(row.confirmation),
    filled: row.filled ?? [],
    submitPressed: row.submitPressed,
    missing: row.missing ?? [],
    costUsd: row.costUsd,
    proof: row.proof ? (JSON.parse(cipher.decrypt(row.proof)) as FillProof) : null,
    at: row.at,
  })

  const putFile = async (key: string, data: Uint8Array): Promise<string | null> => {
    if (!options.files) return null
    await options.files.put(key, cipher.encryptBytes(data))
    return key
  }
  const readFile = async (key: string): Promise<Buffer | null> => {
    if (!options.files) return null
    const data = await options.files.get(key)
    return data ? cipher.decryptBytes(data) : null
  }

  async function getCustomer(userId: string) {
    const [row] = await db.select().from(customers).where(eq(customers.userId, userId))
    return row ? toCustomer(row) : null
  }

  /** Refuses a write for a profile that is being deleted or is gone (see ProfileGoneError). */
  async function alive(userId: string): Promise<void> {
    const [row] = await db.select({ status: customers.status }).from(customers).where(eq(customers.userId, userId))
    if (!row || row.status === 'deleting') throw new ProfileGoneError()
  }

  async function insertMessage(
    userId: string,
    m: { ref: string | null; direction: 'out' | 'in'; mail: OutboundMail | InboundMail; messageId: string; classifiedAs?: ReplyKind; quote?: string },
    extra: { authentic?: boolean; reason?: string } = {},
  ): Promise<{ id: string; duplicate: boolean }> {
    await alive(userId)
    const inbound = 'receivedAt' in m.mail ? (m.mail as InboundMail) : null
    const msgId = id('msg')
    const rawKey = inbound?.raw ? await putFile(`raw/${userId}/${msgId}.eml`, Buffer.from(inbound.raw, 'utf8')) : null
    const inserted = await db
      .insert(messages)
      .values({
        id: msgId,
        userId,
        ref: m.ref,
        direction: m.direction,
        messageId: m.messageId,
        inReplyTo: m.mail.inReplyTo ?? null,
        fromAddr: cipher.encrypt(m.mail.from),
        toAddr: cipher.encrypt(m.mail.to),
        subject: cipher.encrypt(m.mail.subject),
        text: cipher.encrypt(m.mail.text),
        spf: inbound?.spf ?? null,
        dkim: inbound?.dkim ?? null,
        authentic: extra.authentic ?? null,
        authReason: extra.reason ?? null,
        classifiedAs: m.classifiedAs ?? null,
        quote: enc(m.quote),
        rawKey,
        replyTo: enc(inbound?.replyTo),
        // A file name can carry the person's name: encrypted like the mail's subject.
        attachments: inbound?.attachments?.length ? inbound.attachments.map((a) => cipher.encrypt(a)) : null,
        at: inbound?.receivedAt ?? now(),
      })
      .onConflictDoNothing({ target: [messages.userId, messages.messageId] })
      .returning({ id: messages.id })
    if (inserted[0]) return { id: inserted[0].id, duplicate: false }
    const [existing] = await db.select({ id: messages.id }).from(messages).where(and(eq(messages.userId, userId), eq(messages.messageId, m.messageId)))
    if (!existing) throw new Error('message insert conflicted but no row found')
    return { id: existing.id, duplicate: true }
  }

  const deleteFile = async (key: string): Promise<void> => {
    if (options.files) await options.files.delete(key)
  }

  const peopleSearch = createPeopleSearchStore(db, cipher, { put: putFile, delete: deleteFile, deletePrefix: async (prefix) => (options.files ? options.files.deletePrefix(prefix) : 0) }, now, options.peopleSearchMode ?? 'dry_run', alive)
  const householdStore = createHouseholdStore(db, cipher, now)
  const spendStore = createSpendStore(db, now, {
    stepUsd: options.browserStepUsd ?? 0.01,
    owner: (userId) => alive(userId).then(() => userId, () => DELETED_PROFILE),
    payerOf: options.payerOf ?? (async () => null),
    digest: (value) => cipher.digest(value),
  })
  const marketing = createMarketingStore(db, cipher, now)
  const waitlistStore = createWaitlistStore(db, cipher, now)
  const letters = createLettersStore(db, cipher, now)
  const account = createAccountStore(db, cipher, now)
  const updates = createUpdatesStore(db, cipher, now)
  const signedIn = createSignedInStore(db, cipher, now)
  const cases = createCaseStore(db, cipher, now, { signatureNeeded: options.signatureNeeded ?? true, gone: () => new ProfileGoneError() })

  const store: AppStore = {
    db,
    ...householdStore,
    ...createBillingStore(db, now),
    ...createAccessCodeStore(db, cipher, now),
    ...marketing,
    ...peopleSearch,
    ...waitlistStore,
    ...createOpsStore(db, cipher, now),
    ...createRetentionStore(db, cipher, now),
    ...createBackfillStore(db, cipher),
    ...letters,
    ...spendStore,
    ...createHealthStore(db, now),
    ...account,
    ...updates,
    ...signedIn,
    ...cases,

    // ───────────── contracts Store ─────────────

    async getProfile(userId) {
      const c = await getCustomer(userId)
      if (!c || !c.legalName || !c.jurisdiction || c.status === 'deleting') return null
      const profile: Profile & { userId: string; firstLettersApprovedAt: number | null; paused: boolean } = {
        userId,
        legalName: c.legalName,
        replyTo: c.mailbox ?? '',
        // Only confirmed addresses the person chose for letters. The sign-in address is not one unless they say so.
        knownEmails: c.knownEmails.filter((e) => e.verifiedAt != null && e.letters !== false).map((e) => e.address),
        jurisdiction: c.jurisdiction,
        firstLettersApprovedAt: c.firstLettersApprovedAt,
        paused: c.status === 'paused',
      }
      // The signed authorization: letters say who sends them, and the `authorization` letter can produce it.
      const a = c.authorization
      if (a)
        profile.agent = {
          signedAt: a.signedAt,
          signedBy: a.signedName,
          ...(a.onBehalfOf ? { guardian: { name: a.signedName, relationship: a.relationship ?? 'managed_adult' } } : {}),
          ...(a.text ? { text: a.text } : {}),
        }
      if (c.city) profile.city = c.city
      if (c.region) profile.region = c.region
      if (c.country) profile.country = c.country
      return profile
    },

    async listRequests(userId) {
      const rows = await db.select().from(requests).where(eq(requests.userId, userId)).orderBy(asc(requests.brokerId))
      return rows.map(toRequest)
    },

    async getRequest(userId, ref) {
      const [row] = await db.select().from(requests).where(and(eq(requests.userId, userId), eq(requests.ref, ref)))
      return row ? toRequest(row) : null
    },

    async saveRequest(userId, request) {
      await alive(userId)
      const values = requestValues(userId, request)
      const { ref: _ref, userId: _user, ...set } = values
      const rows = await db
        .insert(requests)
        .values(values)
        .onConflictDoUpdate({ target: requests.ref, set, setWhere: eq(requests.userId, userId) })
        .returning({ ref: requests.ref })
      if (!rows[0]) throw new Error(`request ${request.ref} belongs to another user`)
    },

    async addMessage(userId, m) {
      return (await insertMessage(userId, m)).id
    },

    async unhandledInbound(userId) {
      const rows = await db
        .select()
        .from(messages)
        .where(and(eq(messages.userId, userId), eq(messages.direction, 'in'), isNull(messages.handledAt)))
        .orderBy(asc(messages.at))
      return Promise.all(
        rows.map(async (row) => {
          const m = toMessage(row)
          const raw = row.rawKey ? (await readFile(row.rawKey))?.toString('utf8') ?? '' : ''
          const references = raw ? referencesFromRaw(raw) : m.inReplyTo ? [m.inReplyTo] : []
          const mail: InboundMail = {
            to: m.to,
            from: m.from,
            subject: m.subject,
            text: m.text,
            messageId: m.messageId,
            references,
            spf: (m.spf ?? 'unknown') as InboundMail['spf'],
            dkim: (m.dkim ?? 'unknown') as InboundMail['dkim'],
            receivedAt: m.at,
            raw,
          }
          if (m.inReplyTo) mail.inReplyTo = m.inReplyTo
          if (m.replyTo) mail.replyTo = m.replyTo
          if (row.attachments?.length) mail.attachments = row.attachments.map((a) => cipher.decrypt(a))
          const item: Awaited<ReturnType<Store['unhandledInbound']>>[number] = { id: m.id, ref: m.ref, mail, authentic: m.authentic ?? false }
          if (m.authReason) item.reason = m.authReason
          if (m.authentic && m.authReason === PROVISIONAL) item.provisional = true
          if (m.classifiedAs) {
            item.classifiedAs = m.classifiedAs
            item.quote = m.quote ?? ''
          }
          return item
        }),
      )
    },

    async openTasks(userId) {
      return store.listTasks(userId, 'open')
    },

    async classifyMessage(userId, messageId, kind, quote) {
      await db
        .update(messages)
        .set({ classifiedAs: kind, quote: enc(quote) })
        .where(and(eq(messages.userId, userId), or(eq(messages.id, messageId), eq(messages.messageId, messageId))))
    },

    async markHandled(userId, messageId) {
      // Accepts our row id (what unhandledInbound returns) or the RFC Message-ID.
      await db
        .update(messages)
        .set({ handledAt: now() })
        .where(and(eq(messages.userId, userId), or(eq(messages.id, messageId), eq(messages.messageId, messageId))))
    },

    async sentMessageIds(userId) {
      const rows = await db
        .select({ messageId: messages.messageId, ref: messages.ref })
        .from(messages)
        .where(and(eq(messages.userId, userId), eq(messages.direction, 'out'), isNotNull(messages.ref)))
      const map = new Map<string, string>()
      for (const r of rows) {
        if (!r.ref) continue
        // Drivers differ on angle brackets; register both spellings so thread matching never misses.
        const b = bare(r.messageId)
        map.set(b, r.ref)
        map.set(`<${b}>`, r.ref)
      }
      return map
    },

    async addFormRun(userId, ref, result, run = {}) {
      await alive(userId)
      const runId = id('form')
      // The same attempt stored twice (two copies of one turn got the same result) is one run.
      if (run.jobKey) {
        const [seen] = await db.select({ id: formRuns.id }).from(formRuns).where(and(eq(formRuns.userId, userId), eq(formRuns.jobKey, run.jobKey)))
        if (seen) return seen.id
      }
      const screenshotKey = result.screenshot ? await putFile(`screenshots/${userId}/${runId}.png`, Buffer.from(result.screenshot, 'base64')) : null
      const inserted = await db.insert(formRuns).values({
        id: runId,
        userId,
        ref,
        outcome: result.outcome,
        model: result.model,
        steps: result.steps,
        seconds: Math.round(result.seconds),
        // Written from the broker's page, and a confirmation link's address holds a token: encrypted like mail.
        finalUrl: enc(result.finalUrl),
        screenshotKey,
        notes: cipher.encrypt(result.notes),
        kind: result.kind ?? 'form',
        startUrl: enc(run.url),
        reason: result.reason || null,
        confirmation: enc(result.confirmation || null),
        filled: result.filled ?? null,
        submitPressed: result.submitPressed ?? false,
        missing: result.missing ?? null,
        costUsd: result.costUsd ?? null,
        promptTokens: result.promptTokens ?? null,
        completionTokens: result.completionTokens ?? null,
        jobKey: run.jobKey ?? null,
        proof: result.proof ? cipher.encrypt(JSON.stringify(result.proof)) : null,
        at: now(),
      }).onConflictDoNothing({ target: [formRuns.userId, formRuns.jobKey] }).returning({ id: formRuns.id })
      if (inserted[0]) return inserted[0].id
      const [existing] = await db.select({ id: formRuns.id }).from(formRuns).where(and(eq(formRuns.userId, userId), eq(formRuns.jobKey, run.jobKey ?? '')))
      return existing?.id ?? runId
    },

    async addTask(userId, t, opts) {
      await alive(userId)
      const row = { id: id('task'), userId, ref: t.ref, kind: t.kind, title: cipher.encrypt(t.title), body: cipher.encrypt(t.body), options: t.options, status: 'open' as const, messageId: t.messageId ?? null, createdAt: now() }
      await db.insert(tasks).values(row)
      if (options.onTaskCreated && !opts?.quiet) {
        try {
          await options.onTaskCreated(userId, toTask({ ...row, answer: null, resolvedAt: null }))
        } catch {
          // notifications never fail the write
        }
      }
      return row.id
    },

    async addEvent(userId, event) {
      await alive(userId)
      const e = { ...event, summary: oneFullStop(event.summary) }
      await db.insert(events).values({ id: id('evt'), userId, ref: e.ref, actor: e.actor, kind: e.kind, summary: cipher.encrypt(e.summary), data: sealData(e.data), at: now() })
    },

    async scheduleWake(userId, at, trigger) {
      if (!options.scheduleWake) throw new Error('scheduleWake: no scheduler injected into createStore')
      // A turn that outlives its profile must not leave a job behind under the deleted id.
      await alive(userId)
      await options.scheduleWake(userId, at, trigger)
      const t = now()
      await db
        .update(customers)
        .set({
          nextAgentRunAt: sql`CASE WHEN ${customers.nextAgentRunAt} IS NULL OR ${customers.nextAgentRunAt} < ${t} OR ${customers.nextAgentRunAt} > ${at} THEN ${at}::bigint ELSE ${customers.nextAgentRunAt} END`,
        })
        .where(eq(customers.userId, userId))
    },

    // ───────────── API extras ─────────────

    async ensureUser(u) {
      await db
        .insert(user)
        .values({ id: u.id, email: u.email, name: u.name ?? '', emailVerified: true })
        .onConflictDoUpdate({ target: user.id, set: { email: u.email } })
    },

    async getUser(userId) {
      const [row] = await db.select({ id: user.id, email: user.email, name: user.name }).from(user).where(eq(user.id, userId))
      return row ? { id: row.id, email: row.email, name: row.name || null } : null
    },

    getCustomer,

    async ensureCustomer(userId) {
      await db.insert(customers).values({ userId, createdAt: now() }).onConflictDoNothing()
      const c = await getCustomer(userId)
      if (!c) throw new Error('customer insert failed')
      return c
    },

    async updateCustomer(userId, patch) {
      const set: Partial<typeof customers.$inferInsert> = {}
      if ('legalName' in patch) set.legalName = enc(patch.legalName)
      if ('jurisdiction' in patch) set.jurisdiction = patch.jurisdiction ?? null
      if ('city' in patch) set.city = enc(patch.city)
      if ('region' in patch) set.region = enc(patch.region)
      if ('country' in patch) set.country = patch.country ?? null
      if ('mailbox' in patch) set.mailbox = patch.mailbox ? patch.mailbox.toLowerCase() : null
      // Deleting is final: nothing (a pause, an approval arriving late) puts the profile back to work.
      if (patch.status) set.status = sql`case when ${customers.status} = 'deleting' then 'deleting' else ${patch.status} end` as unknown as Customer['status']
      if ('authorization' in patch)
        set.authorization = patch.authorization
          ? {
              ...patch.authorization,
              signedName: cipher.encrypt(patch.authorization.signedName),
              // Where and with what the authorization was signed: proof for a regulator, and personal.
              ip: enc(patch.authorization.ip),
              userAgent: enc(patch.authorization.userAgent),
              ...(patch.authorization.onBehalfOf ? { onBehalfOf: cipher.encrypt(patch.authorization.onBehalfOf) } : {}),
              // The text exactly as it was shown and signed names the person: encrypted like the names in it.
              ...(patch.authorization.text ? { text: cipher.encrypt(patch.authorization.text) } : {}),
            }
          : null
      if ('authorizationRevokedAt' in patch) set.authorizationRevokedAt = patch.authorizationRevokedAt ?? null
      if ('stoppedByPersonAt' in patch) set.stoppedByPersonAt = patch.stoppedByPersonAt ?? null
      if ('firstLettersApprovedAt' in patch) set.firstLettersApprovedAt = patch.firstLettersApprovedAt ?? null
      if ('lastAgentRunAt' in patch) set.lastAgentRunAt = patch.lastAgentRunAt ?? null
      if ('nextAgentRunAt' in patch) set.nextAgentRunAt = patch.nextAgentRunAt ?? null
      // Whoever takes back the consent takes back the work too: in one step, so no job of the case outlives it.
      const stop = patch.status === 'deleting' ? 'deleting' : patch.stoppedByPersonAt ? 'consent_withdrawn' : null
      const withdrawn = ('authorization' in patch && !patch.authorization) || !!patch.authorizationRevokedAt
      if (Object.keys(set).length)
        await db.transaction(async (tx) => {
          await tx.update(customers).set(set).where(eq(customers.userId, userId))
          if (stop) await stopForConsent(tx, userId, 'all', stop, now())
          else if (withdrawn) await stopForConsent(tx, userId, 'acting', 'consent_withdrawn', now())
        })
      const c = await getCustomer(userId)
      if (!c) throw new Error(`no customer ${userId}`)
      return c
    },

    async findCustomerByMailbox(address) {
      const clean = (address.match(/<([^>]+)>/)?.[1] ?? address).trim().toLowerCase()
      const [row] = await db.select().from(customers).where(eq(customers.mailbox, clean))
      return row ? toCustomer(row) : null
    },

    async listActiveUserIds() {
      const rows = await db
        .select({ userId: customers.userId })
        .from(customers)
        .where(and(eq(customers.status, 'active'), isNotNull(customers.firstLettersApprovedAt)))
      return rows.map((r) => r.userId)
    },

    async setAgentRun(userId, run) {
      const set: Partial<typeof customers.$inferInsert> = {}
      if (run.lastRunAt !== undefined) set.lastAgentRunAt = run.lastRunAt
      if (run.nextRunAt !== undefined) set.nextAgentRunAt = run.nextRunAt
      if (Object.keys(set).length) await db.update(customers).set(set).where(eq(customers.userId, userId))
    },

    async setEmailLetters(userId, address, on) {
      const c = await getCustomer(userId)
      const lower = address.trim().toLowerCase()
      if (!c?.knownEmails.some((e) => e.address.toLowerCase() === lower)) return false
      const next = c.knownEmails.map((e) => (e.address.toLowerCase() === lower ? { ...e, letters: on } : e))
      await db
        .update(customers)
        .set({ knownEmails: next.map((e) => ({ ...e, address: cipher.encrypt(e.address) })) })
        .where(eq(customers.userId, userId))
      return true
    },

    async addKnownEmail(userId, address, opts = {}) {
      const c = await getCustomer(userId)
      if (!c) throw new Error(`no customer ${userId}`)
      const lower = address.trim().toLowerCase()
      const list = c.knownEmails
      const existing = list.find((e) => e.address.toLowerCase() === lower)
      if (existing?.verifiedAt != null) return { token: null, alreadyVerified: true }
      const token = randomBytes(24).toString('base64url')
      const next = existing ? list.map((e) => (e === existing ? { ...e, token } : e)) : [...list, { address: lower, verifiedAt: null, token, ...(opts.letters === false ? { letters: false } : {}) }]
      await db
        .update(customers)
        .set({ knownEmails: next.map((e) => ({ ...e, address: cipher.encrypt(e.address) })) })
        .where(eq(customers.userId, userId))
      return { token, alreadyVerified: false }
    },

    async confirmEmailToken(token) {
      if (!token) return null
      const [row] = await db
        .select()
        .from(customers)
        .where(sql`${customers.knownEmails} @> ${JSON.stringify([{ token }])}::jsonb`)
      if (!row) return null
      let address = ''
      const next = row.knownEmails.map((e) => {
        if (e.token !== token) return e
        address = cipher.decrypt(e.address)
        return { address: e.address, verifiedAt: now(), ...(e.letters === false ? { letters: false } : {}) }
      })
      await db.update(customers).set({ knownEmails: next }).where(eq(customers.userId, row.userId))
      return { userId: row.userId, address }
    },

    async seedRequests(userId, list) {
      if (!list.length) return 0
      let inserted = 0
      for (let i = 0; i < list.length; i += 500) {
        const rows = await db
          .insert(requests)
          .values(list.slice(i, i + 500).map((r) => requestValues(userId, r)))
          .onConflictDoNothing()
          .returning({ ref: requests.ref })
        inserted += rows.length
      }
      return inserted
    },

    async deleteDrafts(userId, brokerIds) {
      if (!brokerIds.length) return 0
      const rows = await db
        .delete(requests)
        .where(and(eq(requests.userId, userId), eq(requests.state, 'draft'), isNull(requests.sentAt), inArray(requests.brokerId, brokerIds)))
        .returning({ ref: requests.ref })
      return rows.length
    },

    async addInbound(userId, m) {
      const extra: { authentic: boolean; reason?: string } = { authentic: m.authentic }
      if (m.reason) extra.reason = m.reason
      return insertMessage(userId, { ref: m.ref, direction: 'in', mail: m.mail, messageId: m.mail.messageId }, extra)
    },

    async listMessages(userId, opts = {}) {
      const where = opts.ref ? and(eq(messages.userId, userId), eq(messages.ref, opts.ref)) : eq(messages.userId, userId)
      const rows = await db.select().from(messages).where(where).orderBy(opts.newestFirst ? desc(messages.at) : asc(messages.at)).limit(opts.limit ?? 500)
      return rows.map(toMessage)
    },

    async getMessage(userId, messageRowId) {
      const [row] = await db.select().from(messages).where(and(eq(messages.userId, userId), eq(messages.id, messageRowId)))
      return row ? toMessage(row) : null
    },

    async latestInboundId(userId, ref) {
      const [row] = await db
        .select({ id: messages.id })
        .from(messages)
        .where(and(eq(messages.userId, userId), eq(messages.ref, ref), eq(messages.direction, 'in')))
        .orderBy(desc(messages.at))
        .limit(1)
      return row?.id ?? null
    },

    async lastOutbound(userId, ref) {
      const [row] = await db
        .select()
        .from(messages)
        .where(and(eq(messages.userId, userId), eq(messages.ref, ref), eq(messages.direction, 'out')))
        .orderBy(desc(messages.at))
        .limit(1)
      return row ? toMessage(row) : null
    },

    async letterAddresses(userId, ref) {
      const rows = await db.select({ messageId: messages.messageId, to: messages.toAddr }).from(messages).where(and(eq(messages.userId, userId), eq(messages.ref, ref), eq(messages.direction, 'out'))).orderBy(asc(messages.at), asc(messages.id))
      return new Map(rows.map((r) => [bare(r.messageId), cipher.decrypt(r.to)]))
    },

    async listFormRuns(userId, ref) {
      const rows = await db.select().from(formRuns).where(and(eq(formRuns.userId, userId), eq(formRuns.ref, ref))).orderBy(asc(formRuns.at))
      return rows.map(toFormRun)
    },

    async formAttempts(userId) {
      const rows = await db.select().from(formRuns).where(eq(formRuns.userId, userId)).orderBy(asc(formRuns.at))
      return rows.map(toFormRun).map((r) => ({ id: r.id, ref: r.ref, outcome: r.outcome, at: r.at, kind: r.kind, startUrl: r.startUrl, finalUrl: r.finalUrl, submitPressed: r.submitPressed, missing: r.missing, reason: r.reason }))
    },

    async browserOutages(userId) {
      const rows = await db.execute<{ outcome: string; reason: string | null; at: string | number }>(sql`
        select outcome, reason, at from form_runs where user_id = ${userId}
        union all
        select outcome, null as reason, at from people_search_opt_outs where user_id = ${userId} and not dry_run
        order by at desc limit 50`)
      let outages = 0
      let lastAt = 0
      let busy = false
      for (const r of rows) {
        if (r.outcome !== 'unavailable') break
        if (r.reason === 'abandoned' || r.reason === 'timeout_before_start') continue
        // The latest outage being "every browser was taken" is a busy hour, not a breakdown (form-ladder.ts).
        if (outages === 0) busy = r.reason === 'queue_full'
        outages++
        lastAt = Math.max(lastAt, Number(r.at))
      }
      return { outages, lastAt, ...(busy ? { busy } : {}) }
    },

    async stuckRequests() {
      const rows = await db.select().from(requests).where(eq(requests.state, 'stuck')).orderBy(asc(requests.updatedAt))
      return Promise.all(rows.map(async (r) => {
        const [last] = await db.select().from(formRuns).where(and(eq(formRuns.userId, r.userId), eq(formRuns.ref, r.ref))).orderBy(desc(formRuns.at)).limit(1)
        return { userId: r.userId, ref: r.ref, brokerId: r.brokerId, reason: r.stuckReason ?? 'unknown', since: r.updatedAt, lastRun: last ? toFormRun(last) : null }
      }))
    },

    async deadEnds(at = now()) {
      // Something else must have worked since those failures began: when nothing works, our browser is what is broken.
      const dead = (runs: ReturnType<typeof sql>) => sql`
        with runs as (${runs}),
          ranked as (select key, ok, at, row_number() over (partition by key order by at desc) as n from runs),
          recent as (select key, bool_or(ok) as worked, count(*) as n, min(at) as since, max(at) as last from ranked where n <= ${DEAD_END_FAILURES} group by key)
        select key from recent where not worked and n = ${DEAD_END_FAILURES} and last > ${at - DEAD_END_MS}
          and exists (select 1 from runs where runs.ok and runs.at >= recent.since)`
      const [forms, sites] = await Promise.all([
        // A free audit reads with plain code only: what it cannot read says nothing about the agent.
        // A run with no model never reached the browser, and `unavailable` was our own outage: neither says anything
        // about the broker's form. A demand for ID is an answer, not a failure. Confirmation links are not forms.
        db.execute<{ key: string }>(dead(sql`select r.broker_id as key, f.outcome in ('submitted', 'needs_id') as ok, f.at from form_runs f join requests r on r.ref = f.ref and r.user_id = f.user_id where f.model <> '' and f.outcome <> 'unavailable' and f.kind = 'form'`)),
        // A search our own side could not run (service unreachable, model down) says nothing about the site either.
        // Nor does a site that could not be searched with one person's details (no city on file), or that waited
        // because of a spend cap: it was never tried at all.
        db.execute<{ key: string }>(dead(sql`select p.site_id as key, p.outcome in ('found', 'none') as ok, p.at from people_search_results p left join people_search_scans s on s.id = p.scan_id where p.outcome not in ('not_searchable', 'postponed') and (p.outcome in ('found', 'none') or s.trigger is distinct from 'audit') and p.reason is null`)),
      ])
      return { brokers: new Set([...forms].map((r) => r.key)), sites: new Set([...sites].map((r) => r.key)) }
    },

    async removalHealth(caps) {
      const n = sql<number>`count(*)::int`
      const day = 86_400_000
      const [alerts] = await db.execute<{ n: number }>(sql`select count(*)::int as n from events where kind = 'browser_outage' and at >= ${now() - 14 * day}`)
      // Counted from the spend ledger, the one record the caps are checked against (spend.ts, agent budget.ts).
      const [over] = caps
        ? await db.execute<{ n: number }>(sql`
            with totals as (
              select user_id, coalesce(sum(micro_usd) filter (where at >= ${now() - 30 * day}), 0) / 1e6 as m, coalesce(sum(micro_usd) filter (where at >= ${now() - 365 * day}), 0) / 1e6 as y
              from spend where user_id <> ${DELETED_PROFILE} group by user_id)
            select count(*)::int as n from totals where (${caps.monthUsd}::float8 > 0 and m >= ${caps.monthUsd}::float8) or (${caps.yearUsd}::float8 > 0 and y >= ${caps.yearUsd}::float8)`)
        : [undefined]
      const payers = caps && (caps.monthUsd > 0 || caps.yearUsd > 0) ? await householdStore.sharedPayers() : []
      const atLimit = async (firstUsd: number, addedUsd: number, days: number) => {
        if (firstUsd <= 0) return []
        const [spent, before] = await Promise.all([spendStore.sharedTotals(payers.map((p) => p.payerId), now() - days * day), spendStore.sharedBeforeChange(payers, days * day)])
        return payers.filter((p, i) => spent[i]!.usd >= limitAfterChange((people) => sharedLimitUsd(firstUsd, addedUsd, people), p, days * day, now(), before[i]!)).map((p) => p.payerId)
      }
      const householdsOver = caps && payers.length ? new Set([...(await atLimit(caps.monthUsd, caps.addedMonthUsd, 30)), ...(await atLimit(caps.yearUsd, caps.addedYearUsd, 365))]).size : 0
      const [states, forms, mail, sites, unverified, stuck] = await Promise.all([
        db.select({ brokerId: requests.brokerId, key: requests.state, n }).from(requests).groupBy(requests.brokerId, requests.state),
        db.select({ brokerId: requests.brokerId, key: formRuns.outcome, n, lastAt: sql<number>`max(${formRuns.at})`.mapWith(Number), cost: sql<number>`coalesce(sum(${formRuns.costUsd}), 0)`.mapWith(Number) }).from(formRuns)
          .innerJoin(requests, and(eq(requests.ref, formRuns.ref), eq(requests.userId, formRuns.userId))).groupBy(requests.brokerId, formRuns.outcome),
        db.select({ brokerId: requests.brokerId, key: events.kind, n }).from(events)
          .innerJoin(requests, and(eq(requests.ref, events.ref), eq(requests.userId, events.userId)))
          .where(inArray(events.kind, ['letter_failed', 'letter_bounced', 'letter_complaint'])).groupBy(requests.brokerId, events.kind),
        db.select().from(brokerStats),
        // Sender domains only. The address is encrypted at rest, so the newest rows are opened and counted here;
        // the part before the @ is dropped at once.
        db.select({ from: messages.fromAddr, reason: messages.authReason }).from(messages)
          .where(and(eq(messages.direction, 'in'), eq(messages.authentic, false))).orderBy(desc(messages.at)).limit(UNVERIFIED_SAMPLE),
        db.select({ brokerId: requests.brokerId, key: requests.stuckReason, n }).from(requests).where(eq(requests.state, 'stuck')).groupBy(requests.brokerId, requests.stuckReason),
      ])
      const byDomain = new Map<string, { domain: string; reason: string; n: number }>()
      for (const r of unverified) {
        const domain = senderDomain(cipher.decrypt(r.from))
        const reason = r.reason ?? 'unverified'
        const row = byDomain.get(`${domain} ${reason}`) ?? { domain, reason, n: 0 }
        row.n += 1
        byDomain.set(`${domain} ${reason}`, row)
      }
      const brokers = new Map<string, RemovalHealth['brokers'][number]>()
      const at = (brokerId: string) => {
        let b = brokers.get(brokerId)
        if (!b) brokers.set(brokerId, (b = { brokerId, states: {}, forms: {}, mail: {}, lastFormAt: null }))
        return b
      }
      for (const r of states) at(r.brokerId).states[r.key] = r.n
      for (const r of mail) at(r.brokerId).mail[r.key] = r.n
      for (const r of forms) {
        const b = at(r.brokerId)
        b.forms[r.key] = r.n
        b.lastFormAt = Math.max(b.lastFormAt ?? 0, r.lastAt)
        b.formCostUsd = Math.round(((b.formCostUsd ?? 0) + r.cost) * 1e6) / 1e6
      }
      for (const r of stuck) (at(r.brokerId).stuckWhy ??= {})[r.key ?? 'unknown'] = r.n
      return {
        brokers: [...brokers.values()],
        unverifiedMail: [...byDomain.values()].sort((a, b) => b.n - a.n).slice(0, 200),
        sites: sites.filter((s) => s.brokerId.startsWith('ps:')).map((s) => ({ siteId: s.brokerId.slice(3), submitted: s.formSubmitted, failed: s.formFailed, captcha: s.captchaFailed })),
        ...(alerts?.n ? { outageAlerts: alerts.n } : {}),
        ...(over ? { overCap: over.n } : {}),
        ...(householdsOver ? { householdsOverCap: householdsOver } : {}),
      }
    },

    async getFormRun(userId, runId) {
      const [row] = await db.select().from(formRuns).where(and(eq(formRuns.userId, userId), eq(formRuns.id, runId)))
      return row ? toFormRun(row) : null
    },

    async listTasks(userId, status) {
      const where = status ? and(eq(tasks.userId, userId), eq(tasks.status, status)) : eq(tasks.userId, userId)
      const rows = await db.select().from(tasks).where(where).orderBy(desc(tasks.createdAt))
      return rows.map(toTask)
    },

    async getTask(userId, taskId) {
      const [row] = await db.select().from(tasks).where(and(eq(tasks.userId, userId), eq(tasks.id, taskId)))
      return row ? toTask(row) : null
    },

    async resolveTask(userId, taskId, answer, status = 'done') {
      const [row] = await db
        .update(tasks)
        .set({ status, answer: enc(answer), resolvedAt: now() })
        .where(and(eq(tasks.userId, userId), eq(tasks.id, taskId), eq(tasks.status, 'open')))
        .returning()
      return row ? toTask(row) : null
    },

    async taskAnswer(userId, taskId) {
      const [row] = await db.select().from(tasks).where(and(eq(tasks.userId, userId), eq(tasks.id, taskId)))
      return row ? { ...toTask(row), answer: dec(row.answer) } : null
    },

    async updateTask(userId, taskId, patch) {
      const set: Partial<typeof tasks.$inferInsert> = {}
      if (patch.title !== undefined) set.title = cipher.encrypt(patch.title)
      if (patch.body !== undefined) set.body = cipher.encrypt(patch.body)
      if (Object.keys(set).length) await db.update(tasks).set(set).where(and(eq(tasks.userId, userId), eq(tasks.id, taskId)))
    },

    async eventStats(userId, kind, since = 0) {
      const [row] = await db
        .select({ count: sql<number>`count(*) filter (where ${events.at} >= ${since})::int`, lastAt: sql<number | null>`max(${events.at})` })
        .from(events)
        .where(and(eq(events.userId, userId), eq(events.kind, kind)))
      return { count: Number(row?.count ?? 0), lastAt: row?.lastAt == null ? null : Number(row.lastAt) }
    },

    async usersWithEvent(kind, from, to) {
      return (await db.selectDistinct({ userId: events.userId }).from(events).where(and(eq(events.kind, kind), gte(events.at, from), lte(events.at, to)))).map((r) => r.userId)
    },

    async listEvents(userId, opts = {}) {
      const where = opts.ref ? and(eq(events.userId, userId), eq(events.ref, opts.ref)) : eq(events.userId, userId)
      const rows = await db.select().from(events).where(where).orderBy(desc(events.at)).limit(opts.limit ?? 100)
      return rows.map((r) => ({ id: r.id, at: r.at, actor: r.actor, kind: r.kind, ref: r.ref, summary: cipher.decrypt(r.summary) }))
    },

    async eventData(userId, eventId) {
      const [row] = await db.select({ data: events.data }).from(events).where(and(eq(events.userId, userId), eq(events.id, eventId)))
      return row ? openData(row.data) : null
    },

    async addPushToken(userId, token, platform, sessionId = null) {
      await db.transaction(async (tx) => {
        // One device, one sign-in: when someone else signs in on this phone and registers it, the earlier
        // registrations of the same device go, so the new person never sees the last person's alerts. The same
        // sign-in may register it for several profiles (their own and a dependent they manage).
        await tx.delete(pushTokens).where(and(eq(pushTokens.token, token), sql`${pushTokens.sessionId} is distinct from ${sessionId}`))
        await tx
          .insert(pushTokens)
          .values({ userId, token, platform, sessionId, createdAt: now() })
          .onConflictDoUpdate({ target: [pushTokens.userId, pushTokens.token], set: { platform, sessionId } })
      })
    },

    async listPushTokens(userId) {
      return db.select({ token: pushTokens.token, platform: pushTokens.platform }).from(pushTokens).where(eq(pushTokens.userId, userId))
    },

    async removeSessionPushTokens(sessionId) {
      const rows = await db.delete(pushTokens).where(eq(pushTokens.sessionId, sessionId)).returning({ k: pushTokens.token })
      return rows.length
    },

    async removePushToken(userId, token) {
      await db.delete(pushTokens).where(and(eq(pushTokens.userId, userId), eq(pushTokens.token, token)))
    },

    async removePushTokens(list) {
      if (list.length) await db.delete(pushTokens).where(inArray(pushTokens.token, list))
    },

    readFile,
    deleteFile,

    async listAllFormRuns(userId) {
      const rows = await db.select().from(formRuns).where(eq(formRuns.userId, userId)).orderBy(asc(formRuns.at))
      return rows.map(toFormRun)
    },

    async deleteProfileFiles(userId) {
      if (!options.files) return 0
      if (!/^[A-Za-z0-9_-]+$/.test(userId)) throw new Error('refusing to delete files for an unsafe profile id')
      let n = 0
      for (const prefix of [`raw/${userId}/`, `screenshots/${userId}/`]) n += await options.files.deletePrefix(prefix)
      return n
    },

    async deleteProfile(userId, opts) {
      if (!userId) throw new Error('deleteProfile: no profile id')
      const at = now()
      return db.transaction(async (tx) => {
        const counts: DeletionCounts = {}
        // Locked first: work that is writing to the case ends before its rows go (the order in cases.ts).
        const [cust] = await tx.select({ mailbox: customers.mailbox }).from(customers).where(eq(customers.userId, userId)).for('update')
        await lockCase(tx, userId)
        const [login] = opts.login ? await tx.select({ email: user.email }).from(user).where(eq(user.id, userId)) : []
        // The other people in this profile's household, read before the membership row goes (the scrub below).
        const household = (
          await tx
            .select({ id: householdMembers.profileId })
            .from(householdMembers)
            .where(sql`${householdMembers.householdId} in (select m.household_id from household_members m where m.profile_id = ${userId})`)
        )
          .map((r) => r.id)
          .filter((other) => other !== userId)

        // The household's seat record (HMACs only) outlives the person: their seat ends now and counts for a year,
        // unless nothing was done or spent for them (households.ts `endSeat`). A payer's own record goes with the
        // payer. Asked before the requests are deleted and the spend rows are moved to no one's id.
        const personKey = cipher.digest(userId)
        await tx.update(seatLog).set({ endedAt: at, worked: await seatWorked(tx, userId) }).where(and(eq(seatLog.personKey, personKey), isNull(seatLog.endedAt)))
        await tx.delete(seatLog).where(eq(seatLog.ownerKey, personKey))
        // What a plan of this profile paid for others: the key made from this id goes with it, like the seat record.
        await tx.update(spend).set({ payerKey: null }).where(eq(spend.payerKey, personKey))
        // What the work cost stays as totals, under no one's id. The key of whoever paid for it stays: the household's
        // shared limit still counts it.
        counts.spendKept = (await tx.update(spend).set({ userId: DELETED_PROFILE, ref: null }).where(eq(spend.userId, userId)).returning({ k: spend.id })).length

        // The playbook is about companies and stays. The hashes that stood for this person in its counts are emptied.
        counts.playbookKeys = await forgetPlaybookWitness(tx, cipher, userId)

        counts.requests = (await tx.delete(requests).where(eq(requests.userId, userId)).returning({ k: requests.ref })).length
        counts.messages = (await tx.delete(messages).where(eq(messages.userId, userId)).returning({ k: messages.id })).length
        counts.formRuns = (await tx.delete(formRuns).where(eq(formRuns.userId, userId)).returning({ k: formRuns.id })).length
        counts.tasks = (await tx.delete(tasks).where(eq(tasks.userId, userId)).returning({ k: tasks.id })).length
        counts.complaints = (await tx.delete(complaints).where(eq(complaints.userId, userId)).returning({ k: complaints.id })).length
        counts.events = (await tx.delete(events).where(eq(events.userId, userId)).returning({ k: events.id })).length
        counts.pushTokens = (await tx.delete(pushTokens).where(eq(pushTokens.userId, userId)).returning({ k: pushTokens.token })).length
        await tx.delete(heldTurns).where(eq(heldTurns.userId, userId))
        Object.assign(counts, await cases.deleteCase(tx, userId))
        Object.assign(counts, await peopleSearch.deletePeopleSearch(tx, userId))
        counts.householdMembers = (await tx.delete(householdMembers).where(eq(householdMembers.profileId, userId)).returning({ k: householdMembers.profileId })).length
        // The cached entitlement goes; the subscription itself lives on with the store (Apple, Google, Stripe), where the
        // person cancels it (docs/billing.md, "Account deletion").
        counts.entitlements = (await tx.delete(entitlements).where(eq(entitlements.userId, userId)).returning({ k: entitlements.userId })).length
        await tx.delete(billingEvents).where(eq(billingEvents.userId, userId))
        // A code this person used stays used: the row keeps a keyed hash of the code and their address and nothing else
        // that leads to them, so the same person cannot use it again on a new account (access-codes.ts).
        counts.accessGrants = (await tx.update(accessGrants).set({ userId: null }).where(eq(accessGrants.userId, userId)).returning({ k: accessGrants.id })).length
        // Marketing consent history, suppression and sends go with the account (docs/marketing.md).
        Object.assign(counts, await marketing.deleteMarketing(tx, userId))
        Object.assign(counts, await account.deleteAccountRows(tx, userId))
        Object.assign(counts, await updates.deleteUpdates(tx, userId))
        Object.assign(counts, await signedIn.deleteSignedIn(tx, userId))
        counts.customers = (await tx.delete(customers).where(eq(customers.userId, userId)).returning({ k: customers.userId })).length
        if (opts.login) {
          counts.sessions = (await tx.delete(session).where(eq(session.userId, userId)).returning({ k: session.id })).length
          counts.users = (await tx.delete(user).where(eq(user.id, userId)).returning({ k: user.id })).length // accounts cascade
          if (login?.email) {
            // Pending magic links hold the email in their JSON value.
            const needle = JSON.stringify({ email: login.email }).slice(1, -1).toLowerCase()
            counts.verifications = (await tx.delete(verification).where(sql`position(${needle} in lower(${verification.value})) > 0`).returning({ k: verification.id })).length
            // Their waitlist row, if they joined before signing up: the reason for it is gone with the account.
            counts.waitlist = (await tx.delete(waitlist).where(eq(waitlist.emailHash, waitlistStore.waitlistKey(login.email))).returning({ k: waitlist.id })).length
          }
        }

        // References to this id in other profiles' rows (who attested for a dependent, who signed as guardian, who
        // invited whom, who created a household) are replaced, so the id itself is gone from the database.
        const gone = 'deleted'
        const mentions = (col: unknown) => sql`position(${userId} in ${col}::text) > 0`
        // Event data is encrypted, so SQL cannot search it. The id can only be in events that record who acted for
        // whom (PROFILE_LINK_EVENTS) or in the events of people in the same household: those are opened, scrubbed
        // and sealed again. Rows written before encryption are plain JSON and are replaced in place.
        counts.scrubbedEvents = (
          await tx
            .update(events)
            .set({ data: sql`replace(${events.data}::text, ${userId}, ${gone})::jsonb` })
            .where(and(sql`jsonb_typeof(${events.data}) <> 'string'`, mentions(events.data)))
            .returning({ k: events.id })
        ).length
        const sealed = await tx
          .select({ id: events.id, data: events.data })
          .from(events)
          .where(and(sql`jsonb_typeof(${events.data}) = 'string'`, or(inArray(events.kind, [...PROFILE_LINK_EVENTS]), household.length ? inArray(events.userId, household) : undefined)))
        for (const e of sealed) {
          const text = JSON.stringify(openData(e.data))
          if (!text.includes(userId)) continue
          await tx.update(events).set({ data: cipher.encrypt(text.replaceAll(userId, gone)) }).where(eq(events.id, e.id))
          counts.scrubbedEvents++
        }
        counts.scrubbedAuthorizations = (
          await tx
            .update(customers)
            .set({ authorization: sql`replace(${customers.authorization}::text, ${userId}, ${gone})::jsonb` })
            .where(mentions(customers.authorization))
            .returning({ k: customers.userId })
        ).length
        await tx.update(householdMembers).set({ invitedBy: null }).where(eq(householdMembers.invitedBy, userId))
        await tx.update(households).set({ createdBy: gone }).where(eq(households.createdBy, userId))

        // tombstoneDays 0 (self mode): the mailbox is the person's own, nothing about it is kept.
        if (cust?.mailbox && opts.tombstoneDays > 0) {
          const addressHash = cipher.digest(cust.mailbox.toLowerCase())
          const expiresAt = at + opts.tombstoneDays * 86_400_000
          await tx.insert(mailboxTombstones).values({ addressHash, deletedAt: at, expiresAt }).onConflictDoUpdate({ target: mailboxTombstones.addressHash, set: { deletedAt: at, expiresAt } })
          counts.mailboxTombstoned = 1
        }
        await tx.delete(mailboxTombstones).where(sql`${mailboxTombstones.expiresAt} < ${at}`)
        // Every deletion leaves a keyed hash of the id, mailbox or not (someone who only ran the free audit has none),
        // so `ops redo-deletions` can find this profile in a restored backup. Kept as long as a tombstone, then emptied.
        const profileHash = opts.tombstoneDays > 0 ? cipher.digest(userId) : null
        await tx.update(deletionLog).set({ profileHash: null }).where(and(isNotNull(deletionLog.profileHash), sql`${deletionLog.at} < ${at - opts.tombstoneDays * 86_400_000}`))
        await tx.insert(deletionLog).values({ id: id('del'), at, kind: opts.kind, counts, profileHash })
        return counts
      })
    },

    async isMailboxTombstoned(address) {
      const clean = (address.match(/<([^>]+)>/)?.[1] ?? address).trim().toLowerCase()
      if (!clean) return false
      const [row] = await db
        .select({ k: mailboxTombstones.addressHash })
        .from(mailboxTombstones)
        .where(and(eq(mailboxTombstones.addressHash, cipher.digest(clean)), sql`${mailboxTombstones.expiresAt} >= ${now()}`))
      return !!row
    },
  }
  return store
}
