// An in-memory Store for tests and local experiments. It runs the same authenticity check as the real inbound path.

import type { ActivityItem, AgentTrigger, FillResult, InboundMail, ListingNeeds, OutboundMail, PeopleSearchMode, SearchHintsInput, Task } from '@sepia/contracts'
import { authenticate, refsIn, requestForSender, type Broker, type Profile, type ReplyKind, type Request } from '@sepia/core'
import { trailingOutages } from '../form-ladder.ts'
import { formRequestFor } from '../form-mail.ts'
import { PS_REF_PREFIX, type AgentListing } from '../people-search.ts'
import type { AgentStore, SpendEntry } from '../turn.ts'

export type StoredProfile = Profile & { userId: string; firstLettersApprovedAt: number | null; paused: boolean }

export interface StoredMessage {
  id: string
  userId: string
  ref: string | null
  direction: 'out' | 'in'
  mail: OutboundMail | InboundMail
  messageId: string
  classifiedAs?: ReplyKind
  quote?: string
  handled: boolean
  authentic: boolean
  reason?: string
  /** Signed and on our thread, from a sender not approved for the broker yet. */
  provisional?: boolean
  /** Classified but not applied until the sender's domain is approved. */
  held?: boolean
}

export interface StoredEvent extends ActivityItem {
  userId: string
  data?: unknown
}

export interface MemoryStore extends AgentStore {
  profiles: Map<string, StoredProfile>
  requests: Map<string, Map<string, Request>>
  messages: StoredMessage[]
  formRuns: { id: string; userId: string; ref: string; at: number; result: FillResult; url?: string; jobKey?: string }[]
  tasks: (Task & { userId: string; answer?: string | null; quiet?: boolean })[]
  /** Sender domains seen that are not on a broker's list, and the ones the operator approved. */
  senderDomains: { brokerId: string; domain: string; seen: 'mail' | 'link' }[]
  approved: Map<string, string[]>
  events: StoredEvent[]
  wakes: { userId: string; at: number; trigger: AgentTrigger }[]
  /** The spend ledger: one entry per model run and per browser run that used a model. */
  spend: (SpendEntry & { userId: string; at: number; payerId?: string | null })[]
  /** Who pays for a profile through a plan for several people: noted on each new ledger entry, as the database store does. */
  payers: Map<string, string>
  /** People-search: listings per user, opt-out runs, and the mode per user (default dry_run). */
  listings: (AgentListing & { userId: string; taskId?: string | null; needs?: ListingNeeds | null })[]
  optOutRuns: { id: string; userId: string; listingId: string; at: number; kind: 'opt_out' | 'verify'; result: FillResult; dryRun: boolean }[]
  siteStats: { siteId: string; outcome: string; model: string }[]
  modes: Map<string, PeopleSearchMode>
  /** People-search details per user (birth year or date, past cities, ...). */
  hints: Map<string, SearchHintsInput>
  addListing(userId: string, l: Omit<AgentListing, 'id' | 'attempts' | 'retryAt'> & { id?: string; attempts?: number; retryAt?: number | null }): string
  /** Deliver mail tagged as a people-search confirmation for a listing (what the API's inbound path does). */
  deliverPeopleSearch(userId: string, listingId: string, mail: InboundMail): string
  setProfile(p: StoredProfile): void
  /** Deliver inbound mail the way the mail pipeline does: authenticate it, then store it unhandled. Returns its id. */
  deliver(userId: string, mail: InboundMail): Promise<string>
  openTasks(userId: string): Promise<Task[]>
}

export function createMemoryStore(options: { brokerFor: (brokerId: string) => Broker | undefined; clock?: () => number }): MemoryStore {
  const clock = options.clock ?? Date.now
  let seq = 0
  const id = (p: string) => `${p}${++seq}`
  const requests = new Map<string, Map<string, Request>>()
  const reqs = (userId: string) => {
    let m = requests.get(userId)
    if (!m) requests.set(userId, (m = new Map()))
    return m
  }
  const clone = <T>(v: T): T => structuredClone(v)

  const store: MemoryStore = {
    profiles: new Map(),
    requests,
    messages: [],
    formRuns: [],
    tasks: [],
    senderDomains: [],
    approved: new Map(),
    events: [],
    wakes: [],
    spend: [],
    payers: new Map(),
    listings: [],
    optOutRuns: [],
    siteStats: [],
    modes: new Map(),
    hints: new Map(),
    addListing(userId, l) {
      const lid = l.id ?? id('lst')
      store.listings.push({ attempts: 0, retryAt: null, ...clone(l), id: lid, userId })
      return lid
    },
    deliverPeopleSearch(userId, listingId, mail) {
      const mid = id('m')
      store.messages.push({ id: mid, userId, ref: `${PS_REF_PREFIX}${listingId}`, direction: 'in', mail: clone(mail), messageId: mail.messageId, handled: false, authentic: true })
      return mid
    },
    async peopleSearchMode(userId) {
      return store.modes.get(userId) ?? 'dry_run'
    },
    async getSearchHints(userId) {
      return clone(store.hints.get(userId) ?? {})
    },
    async listListings(userId, statuses) {
      return store.listings.filter((l) => l.userId === userId && (!statuses || statuses.includes(l.status))).map(({ userId: _u, ...l }) => clone(l))
    },
    async getListing(userId, lid) {
      const l = store.listings.find((x) => x.userId === userId && x.id === lid)
      if (!l) return null
      const { userId: _u, ...rest } = l
      return clone(rest)
    },
    async setListingStatus(userId, lid, status, extra = {}) {
      const l = store.listings.find((x) => x.userId === userId && x.id === lid)
      if (!l) return
      l.status = status
      if (extra.attempts !== undefined) l.attempts = extra.attempts
      if (extra.retryAt !== undefined) l.retryAt = extra.retryAt
      if (extra.needs !== undefined) l.needs = extra.needs
      if (extra.submittedAt !== undefined) l.submittedAt = extra.submittedAt
      if (extra.confirmMailAt !== undefined) l.confirmMailAt = extra.confirmMailAt
      if (extra.recordKnown !== undefined) l.recordKnown = extra.recordKnown
      if (extra.pickChecked !== undefined) l.pickChecked = extra.pickChecked
    },
    async noteForm(userId, lid, { closedAt, cardAt }) {
      const l = store.listings.find((x) => x.userId === userId && x.id === lid)
      if (l && closedAt !== undefined) l.formClosedAt = closedAt
      if (l && cardAt !== undefined) l.formCardAt = cardAt
    },
    async setListingTask(userId, lid, taskId) {
      const l = store.listings.find((x) => x.userId === userId && x.id === lid)
      if (l) l.taskId = taskId
    },
    async recordSiteStat(siteId, outcome, model) {
      store.siteStats.push({ siteId, outcome, model })
    },
    async addOptOutRun(userId, listingId, run) {
      const rid = id('o')
      store.optOutRuns.push({ id: rid, userId, listingId, at: clock(), ...clone(run) })
      return rid
    },
    setProfile(p) {
      store.profiles.set(p.userId, p)
    },
    async getProfile(userId) {
      const p = store.profiles.get(userId)
      return p ? clone(p) : null
    },
    async listRequests(userId) {
      return [...reqs(userId).values()].map(clone)
    },
    async getRequest(userId, ref) {
      const r = reqs(userId).get(ref)
      return r ? clone(r) : null
    },
    async saveRequest(userId, request) {
      reqs(userId).set(request.ref, clone(request))
    },
    async addMessage(userId, m) {
      const mid = id('m')
      store.messages.push({ id: mid, userId, ref: m.ref, direction: m.direction, mail: clone(m.mail), messageId: m.messageId, classifiedAs: m.classifiedAs, quote: m.quote, handled: m.direction === 'out', authentic: m.direction === 'out' || m.ref !== null })
      return mid
    },
    // The same decisions as the API's inbound path (apps/api/src/inbound.ts), without people-search.
    async deliver(userId, mail) {
      const sent = await store.sentMessageIds(userId)
      const brokerOf = (ref: string) => {
        const r = reqs(userId).get(ref)
        const b = r ? options.brokerFor(r.brokerId) : undefined
        return b ? { ...b, domains: [...b.domains, ...(store.approved.get(b.id) ?? [])] } : undefined
      }
      let auth = authenticate(mail, sent, brokerOf)
      if (!auth.ok && auth.reason === 'no_reference') {
        // As the API's inbound path does: mail that names no letter may still answer a web form we submitted.
        const form = formRequestFor(mail, [...reqs(userId).values()], options.brokerFor, await store.formAttempts!(userId))
        // Or it is signed mail from a broker's own domain that belongs to the one open request for that broker.
        const bySender = form ? undefined : requestForSender(mail, [...reqs(userId).values()], brokerOf)
        if (form) auth = { ok: true, ref: form.ref, via: 'thread' }
        else if (bySender) auth = { ok: true, ref: bySender, via: 'thread' }
      }
      const mid = id('m')
      // Mail that fails the check but names one of the customer's own requests keeps that reference, so they can read it there.
      const named = auth.ok ? [] : refsIn(mail.subject).filter((r) => reqs(userId).has(r))
      const ref = auth.ok ? auth.ref : named.length === 1 ? named[0]! : null
      if (auth.ok && auth.provisional) store.senderDomains.push({ brokerId: reqs(userId).get(auth.ref)!.brokerId, domain: auth.senderDomain, seen: 'mail' })
      store.messages.push({ id: mid, userId, ref, direction: 'in', mail: clone(mail), messageId: mail.messageId, handled: false, authentic: auth.ok, ...(auth.ok ? (auth.provisional ? { provisional: true } : {}) : { reason: auth.reason }) })
      return mid
    },
    async unhandledInbound(userId) {
      return store.messages
        .filter((m) => m.userId === userId && m.direction === 'in' && !m.handled)
        .map((m) => ({
          id: m.id,
          ref: m.ref,
          mail: clone(m.mail as InboundMail),
          authentic: m.authentic,
          ...(m.reason ? { reason: m.reason } : {}),
          ...(m.provisional ? { provisional: true } : {}),
          ...(m.classifiedAs ? { classifiedAs: m.classifiedAs, quote: m.quote ?? '' } : {}),
        }))
    },
    async approvedDomains() {
      return new Map(store.approved)
    },
    async noteSenderDomain(brokerId, domain, seen) {
      store.senderDomains.push({ brokerId, domain, seen })
    },
    async heldRefs(userId) {
      return new Set(store.messages.filter((m) => m.userId === userId && m.direction === 'in' && m.held && m.ref).map((m) => m.ref!))
    },
    async holdMessage(userId, messageId, kind, quote) {
      const m = store.messages.find((x) => x.userId === userId && x.id === messageId)
      if (m) Object.assign(m, { classifiedAs: kind, quote, held: true, handled: true })
    },
    async resolveTask(userId, taskId, answer, status = 'done') {
      const t = store.tasks.find((x) => x.userId === userId && x.id === taskId)
      if (t) Object.assign(t, { status, answer })
    },
    async taskAnswer(userId, taskId) {
      const t = store.tasks.find((x) => x.userId === userId && x.id === taskId)
      if (!t) return null
      const { userId: _u, quiet: _q, ...task } = t
      return { ...clone(task), answer: t.answer ?? null }
    },
    async eventStats(userId, kind, since = 0) {
      const all = store.events.filter((e) => e.userId === userId && e.kind === kind)
      return { count: all.filter((e) => e.at >= since).length, lastAt: all.length ? Math.max(...all.map((e) => e.at)) : null }
    },
    async markHandled(userId, messageId) {
      const m = store.messages.find((x) => x.userId === userId && x.id === messageId)
      if (m) m.handled = true
    },
    async classifyMessage(userId, messageId, kind, quote) {
      const m = store.messages.find((x) => x.userId === userId && x.id === messageId)
      if (m) Object.assign(m, { classifiedAs: kind, quote })
    },
    async sentMessageIds(userId) {
      return new Map(store.messages.filter((m) => m.userId === userId && m.direction === 'out' && m.ref).map((m) => [m.messageId, m.ref as string]))
    },
    async addFormRun(userId, ref, result, run = {}) {
      // The same attempt recorded twice (two copies of one turn) is one run.
      const seen = run.jobKey ? store.formRuns.find((f) => f.userId === userId && f.jobKey === run.jobKey) : undefined
      if (seen) return seen.id
      const fid = id('f')
      store.formRuns.push({ id: fid, userId, ref, at: clock(), result: clone(result), ...run })
      return fid
    },
    async formAttempts(userId) {
      return store.formRuns
        .filter((f) => f.userId === userId)
        .map((f) => ({ id: f.id, ref: f.ref, outcome: f.result.outcome, at: f.at, kind: f.result.kind ?? 'form', startUrl: f.url ?? null, finalUrl: f.result.finalUrl, submitPressed: f.result.submitPressed ?? false, missing: f.result.missing ?? [], reason: f.result.reason ?? null }))
    },
    async browserOutages(userId) {
      const runs = [...store.formRuns.filter((f) => f.userId === userId).map((f) => ({ outcome: f.result.outcome, reason: f.result.reason ?? null, at: f.at })), ...store.optOutRuns.filter((o) => o.userId === userId && !o.dryRun).map((o) => ({ outcome: o.result.outcome, reason: null, at: o.at }))]
      return trailingOutages(runs.sort((a, b) => a.at - b.at))
    },
    async addTask(userId, t, opts) {
      const tid = id('t')
      store.tasks.push({ ...clone(t), id: tid, userId, status: 'open', createdAt: clock(), ...(opts?.quiet ? { quiet: true } : {}) })
      return tid
    },
    async openTasks(userId) {
      return store.tasks.filter((t) => t.userId === userId && t.status === 'open').map(({ userId: _u, answer: _a, quiet: _q, ...t }) => clone(t))
    },
    async addEvent(userId, e) {
      store.events.push({ ...clone(e), id: id('e'), at: clock(), userId })
    },
    async scheduleWake(userId, at, trigger) {
      store.wakes.push({ userId, at, trigger: clone(trigger) })
    },
    async countEvents(userId, kind, since) {
      return store.events.filter((e) => e.userId === userId && e.kind === kind && e.at >= since).length
    },
    async addSpend(userId, e) {
      store.spend.push({ ...clone(e), userId, at: clock(), payerId: store.payers.get(userId) ?? null })
    },
    async addBrowserSpend(userId, kind, run, extra = {}) {
      // As packages/db/src/spend.ts `browserRunCost`: the run's own figure, else an estimate of 1 cent a model step.
      // No figure (absent or null) and a reported zero for a run that took model steps are both "unknown".
      const reported = typeof run.costUsd === 'number' && run.costUsd > 0 ? run.costUsd : null
      if (!run.model || (reported === null && run.steps <= 0 && typeof run.costUsd !== 'number')) return 0
      const usd = reported ?? run.steps * 0.01
      store.spend.push({ kind, model: run.model, usd, estimated: reported === null && run.steps > 0, outcome: run.outcome, steps: run.steps, ...extra, userId, at: clock(), payerId: store.payers.get(userId) ?? null })
      return usd
    },
    async spentSince(userId, since, kinds) {
      return store.spend.filter((x) => x.userId === userId && x.at >= since && (!kinds || kinds.includes(x.kind))).reduce((n, x) => n + x.usd, 0)
    },
    async sharedSpend(payerId, since, kinds) {
      const by = new Map<string, number>()
      for (const x of store.spend) if (x.at >= since && (!kinds || kinds.includes(x.kind)) && (x.payerId === payerId || (x.userId === payerId && !x.payerId))) by.set(x.userId, (by.get(x.userId) ?? 0) + x.usd)
      return [...by].map(([userId, usd]) => ({ userId, usd }))
    },
    async spentByAllSince(since, kinds) {
      return store.spend.filter((x) => x.at >= since && (!kinds || kinds.includes(x.kind))).reduce((n, x) => n + x.usd, 0)
    },
  }
  return store
}
