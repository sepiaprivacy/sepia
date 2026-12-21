// An in-memory Store for tests and local experiments. It runs the same authenticity check as the real inbound path.

import type { ActivityItem, AgentTrigger, FillResult, InboundMail, OutboundMail, Task } from '@brokerhub/contracts'
import { authenticate, type Broker, type Profile, type ReplyKind, type Request } from '@brokerhub/core'
import type { AgentStore } from '../turn.ts'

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
}

export interface StoredEvent extends ActivityItem {
  userId: string
  data?: unknown
}

export interface MemoryStore extends AgentStore {
  profiles: Map<string, StoredProfile>
  requests: Map<string, Map<string, Request>>
  messages: StoredMessage[]
  formRuns: { id: string; userId: string; ref: string; result: FillResult }[]
  tasks: (Task & { userId: string })[]
  events: StoredEvent[]
  wakes: { userId: string; at: number; trigger: AgentTrigger }[]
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
    events: [],
    wakes: [],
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
    async deliver(userId, mail) {
      const sent = await store.sentMessageIds(userId)
      const auth = authenticate(mail, sent, (ref) => {
        const r = reqs(userId).get(ref)
        return r ? options.brokerFor(r.brokerId) : undefined
      })
      const mid = id('m')
      store.messages.push({ id: mid, userId, ref: auth.ok ? auth.ref : null, direction: 'in', mail: clone(mail), messageId: mail.messageId, handled: false, authentic: auth.ok, ...(auth.ok ? {} : { reason: auth.reason }) })
      return mid
    },
    async unhandledInbound(userId) {
      return store.messages
        .filter((m) => m.userId === userId && m.direction === 'in' && !m.handled)
        .map((m) => ({ id: m.id, ref: m.ref, mail: clone(m.mail as InboundMail), authentic: m.authentic, ...(m.reason ? { reason: m.reason } : {}) }))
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
    async addFormRun(userId, ref, result) {
      const fid = id('f')
      store.formRuns.push({ id: fid, userId, ref, result: clone(result) })
      return fid
    },
    async addTask(userId, t) {
      const tid = id('t')
      store.tasks.push({ ...clone(t), id: tid, userId, status: 'open', createdAt: clock() })
      return tid
    },
    async openTasks(userId) {
      return store.tasks.filter((t) => t.userId === userId && t.status === 'open').map(({ userId: _u, ...t }) => clone(t))
    },
    async addEvent(userId, e) {
      store.events.push({ ...clone(e), id: id('e'), at: clock(), userId })
    },
    async scheduleWake(userId, at, trigger) {
      store.wakes.push({ userId, at, trigger: clone(trigger) })
    },
  }
  return store
}
