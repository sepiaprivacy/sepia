// In-memory Broker Hub API with realistic fixtures (real broker names and registry stats from packages/broker-data,
// letters rendered by @brokerhub/core). Lets the whole app run with EXPO_PUBLIC_API_MOCK=1 and no backend.

import { letter, newRequest, type Broker, type JurisdictionId, type Profile, type RequestState } from '@brokerhub/core'
import type { ActivityItem, Dashboard, Group, Me, RequestDetail, RequestRow, Task, Totals } from '@brokerhub/contracts'
import { FAMOUS_BROKERS, MORE_BROKERS, REGISTRY, type BrokerFact } from '../data/brokerFacts'
import { config, needsAuthorization, needsSignIn } from '../lib/config'

import { kv } from '../lib/storage'
import { ApiError, type Api, type Customer } from './types'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const KEY = 'brokerhub.mock.v1'
export const MOCK_SCREENSHOT = 'mock-asset://form-confirmation'

interface MockState {
  signedInEmail: string | null
  customer: Customer | null
  taskStatus: Record<string, Task['status']>
  answers: Record<string, string>
  lastRunAt: number | null
  workingUntil: number
}

const demoCustomer = (approvedAt: number): Customer => ({
  legalName: 'Jordan Rivera',
  jurisdiction: 'us-ca',
  city: 'Oakland',
  region: 'CA',
  country: 'US',
  knownEmails: [
    { address: 'jordan.rivera@gmail.com', verifiedAt: approvedAt - DAY },
    { address: 'jrivera@hey.com', verifiedAt: approvedAt - DAY },
    { address: 'jordan@riverastudio.co', verifiedAt: null },
  ],
  mailbox: 'jordan.k7x2@brokerhub-mail.com',
  status: 'active',
  onboardingStep: 'done',
  firstLettersApprovedAt: approvedAt,
  authorizedAt: needsAuthorization ? approvedAt - HOUR : null,
})

const freshCustomer = (): Customer => ({
  legalName: null,
  jurisdiction: null,
  city: null,
  region: null,
  country: null,
  knownEmails: [],
  mailbox: null,
  status: 'onboarding',
  onboardingStep: 'profile',
  firstLettersApprovedAt: null,
  authorizedAt: null,
})

function initialState(): MockState {
  if (config.mockStart === 'dashboard') {
    const approvedAt = Date.now() - 38 * DAY
    return { signedInEmail: 'jordan.rivera@gmail.com', customer: demoCustomer(approvedAt), taskStatus: {}, answers: {}, lastRunAt: Date.now() - 47 * 60_000, workingUntil: 0 }
  }
  return { signedInEmail: null, customer: null, taskStatus: {}, answers: {}, lastRunAt: null, workingUntil: 0 }
}

let state: MockState = initialState()
let loaded: Promise<void> | null = null
function load() {
  loaded ??= kv.get<MockState>(KEY).then((saved) => {
    if (saved) state = { ...initialState(), ...saved }
  })
  return loaded
}
const save = () => kv.set(KEY, state)

const wait = (ms = 250 + Math.random() * 350) => new Promise((r) => setTimeout(r, ms))

/** Mock session: called by the auth layer in mock mode. */
export const mockAuth = {
  async session(): Promise<string | null> {
    await load()
    return state.signedInEmail
  },
  async signIn(email: string) {
    await load()
    await wait(700)
    state.signedInEmail = email.trim().toLowerCase()
    state.customer ??= freshCustomer()
    await save()
  },
  async signOut() {
    await load()
    state.signedInEmail = null
    await save()
  },
  /** Start over (Settings > Reset demo). */
  async reset() {
    state = initialState()
    fixtureCache = null
    await kv.remove(KEY)
  },
}

// ───────────────────────────── fixtures ─────────────────────────────

function rng(seed: number) {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const toBroker = (b: BrokerFact): Broker => ({ id: b.id, name: b.name, email: b.email ?? undefined, domains: b.domains, sources: ['ca'], website: b.site ? `https://${b.site}` : undefined })

const LABEL: Record<RequestState, [string, Group]> = {
  draft: ['Written, not sent', 'queued'],
  sent: ['Letter sent', 'waiting'],
  acknowledged: ['Acknowledged', 'waiting'],
  answered: ['We answered their excuse', 'waiting'],
  form_needed: ['Filling their form', 'waiting'],
  verify_needed: ['Confirming the request', 'waiting'],
  complaint_ready: ['Ready for the regulator', 'stuck'],
  deleted: ['Deleted', 'removed'],
  no_record: ['Holds nothing on you', 'removed'],
  opted_out: ['Opted out', 'removed'],
  not_a_broker: ['Not a broker', 'off'],
  bounced: ['Address bounced', 'stuck'],
  skipped: ['Skipped', 'off'],
}

interface Fixture {
  rows: RequestRow[]
  events: ActivityItem[]
  tasks: Task[]
  states: Map<string, RequestState>
}

/** A request's script: final state plus what happened on the way, in days after the first letter. */
type Script = { state: RequestState; channel?: 'email' | 'form'; reply?: number; overdue?: boolean; task?: Task['kind']; sentDay: number }

function scripts(ageDays: number, count: number): Script[] {
  if (ageDays < 1) {
    // Day one: the first batch just went out.
    return Array.from({ length: count }, (_, i) => (i < 20 ? { state: 'sent', sentDay: 0 } : { state: 'draft', sentDay: 0 }))
  }
  const plan: Script[] = [
    { state: 'deleted', sentDay: 0, reply: 6 },
    { state: 'no_record', sentDay: 0, reply: 2 },
    { state: 'deleted', sentDay: 0, reply: 12 },
    { state: 'deleted', sentDay: 0, reply: 9, channel: 'form' },
    { state: 'opted_out', sentDay: 0, reply: 4 },
    { state: 'sent', sentDay: 0, task: 'unclear_reply', reply: 5 },
    { state: 'deleted', sentDay: 0, reply: 3 },
    { state: 'form_needed', sentDay: 0, channel: 'form', task: 'form_blocked' },
    { state: 'deleted', sentDay: 0, reply: 21 },
    { state: 'acknowledged', sentDay: 0, reply: 2 },
    { state: 'no_record', sentDay: 0, reply: 1 },
    { state: 'complaint_ready', sentDay: 0, reply: 30 },
    { state: 'sent', sentDay: 0, overdue: true },
    { state: 'deleted', sentDay: 0, reply: 14, channel: 'form' },
    { state: 'answered', sentDay: 0, reply: 8 },
    { state: 'no_record', sentDay: 1, reply: 5 },
    { state: 'deleted', sentDay: 1, reply: 10 },
    { state: 'sent', sentDay: 1, overdue: true },
    { state: 'opted_out', sentDay: 1, reply: 7 },
    { state: 'deleted', sentDay: 1, reply: 4 },
  ]
  const out: Script[] = []
  const r = rng(7)
  for (let i = 0; i < count; i++) {
    if (i < plan.length) out.push(plan[i]!)
    else if (i < 46) {
      const sentDay = 1 + Math.floor((i - plan.length) / 6) * 2
      const roll = r()
      if (roll < 0.25) out.push({ state: 'deleted', sentDay, reply: 3 + Math.floor(r() * 10) })
      else if (roll < 0.4) out.push({ state: 'no_record', sentDay, reply: 2 + Math.floor(r() * 6) })
      else if (roll < 0.47) out.push({ state: 'bounced', sentDay, reply: 0 })
      else if (roll < 0.52) out.push({ state: 'not_a_broker', sentDay, reply: 4 })
      else out.push({ state: 'sent', sentDay, overdue: i === 31 })
    } else out.push({ state: 'draft', sentDay: 0 })
  }
  return out
}

function buildFixture(customer: Customer): Fixture {
  const approvedAt = customer.firstLettersApprovedAt ?? Date.now()
  const ageDays = (Date.now() - approvedAt) / DAY
  const facts = [...FAMOUS_BROKERS, ...MORE_BROKERS].filter((b) => b.email)
  const list = scripts(ageDays, facts.length)
  const rows: RequestRow[] = []
  const events: ActivityItem[] = []
  const tasks: Task[] = []
  const states = new Map<string, RequestState>()
  const r = rng(42)
  let eid = 0
  const ev = (at: number, actor: ActivityItem['actor'], kind: string, ref: string | null, summary: string) => {
    if (at <= Date.now()) events.push({ id: `e${++eid}`, at, actor, kind, ref, summary })
  }
  const lawDays = 45

  facts.forEach((b, i) => {
    const s = list[i]!
    const ref = `req-${(0x3a1f0000 + i * 7919).toString(16).slice(-8)}`
    const name = b.display
    const sentAt = s.state === 'draft' ? null : approvedAt + s.sentDay * DAY + Math.floor(r() * 6) * HOUR
    let dueAt = sentAt ? sentAt + lawDays * DAY : null
    if (s.overdue && sentAt) dueAt = Date.now() - (2 + Math.floor(r() * 5)) * DAY
    const [label0, group0] = LABEL[s.state]
    let label = label0
    let group = group0
    if (s.task === 'form_blocked' || s.task === 'unclear_reply') {
      group = 'needs_you'
      label = s.task === 'form_blocked' ? 'Form blocked' : 'Reply needs you'
    }
    const overdue = !!(dueAt && dueAt < Date.now() && group === 'waiting')
    if (overdue) label = 'Past deadline'
    const channel = s.channel ?? 'email'
    rows.push({ ref, brokerId: b.id, broker: name, site: b.site, state: s.state, label, group, channel, sentAt, dueAt: group === 'removed' || group === 'off' ? null : dueAt, overdue })
    states.set(ref, s.state)

    if (sentAt && channel === 'email') ev(sentAt, 'agent', 'letter_sent', ref, `Sent the deletion letter to ${name}`)
    if (sentAt && channel === 'form') ev(sentAt, 'agent', 'form_started', ref, `${name} only takes requests through its web form — filling it`)
    const replyAt = sentAt && s.reply !== undefined ? sentAt + s.reply * DAY + 3 * HOUR : null
    if (replyAt) {
      const says: Partial<Record<RequestState, string>> = {
        deleted: 'says deleted',
        no_record: 'says it holds nothing on you',
        opted_out: 'opted you out (deletion still asked)',
        acknowledged: 'acknowledged the request',
        answered: 'asked for ID — the agent refused and answered',
        complaint_ready: 'refused twice — complaint packet ready',
        bounced: 'address bounced',
        not_a_broker: 'says it is not a data broker',
      }
      if (channel === 'form' && s.state === 'deleted') {
        ev(sentAt! + DAY, 'agent', 'form_submitted', ref, `Filled ${name}'s form — confirmation screenshot saved`)
      }
      const line = says[s.state]
      if (line) ev(replyAt, 'broker', 'reply', ref, `${name}: ${line}`)
    }
    if (s.overdue && dueAt) ev(dueAt + HOUR, 'agent', 'reminder_sent', ref, `${name} missed the legal deadline — reminder sent`)
    if (s.task === 'form_blocked') {
      ev((sentAt ?? approvedAt) + 2 * DAY, 'agent', 'form_failed', ref, `${name}'s form asked for a phone number — asked you`)
      tasks.push({
        id: `task-form-${ref}`,
        ref,
        kind: 'form_blocked',
        title: `${name}'s form wants a phone number`,
        body: `${name} only accepts deletion requests through its web form, and the form will not submit without a phone number. Your privacy address is already filled in. Should the agent give your phone number, or skip ${name} and escalate instead?`,
        options: ['Use my phone number', `Skip ${name}`, 'Escalate to the regulator'],
        status: 'open',
        createdAt: (sentAt ?? approvedAt) + 2 * DAY,
      })
    }
    if (s.task === 'unclear_reply' && replyAt) {
      ev(replyAt, 'broker', 'reply', ref, `${name} replied — unclear, asked you`)
      tasks.push({
        id: `task-unclear-${ref}`,
        ref,
        kind: 'unclear_reply',
        title: `${name}'s reply is unclear`,
        body: `${name} replied: "Your preferences have been updated." It does not say whether your data was deleted. Should the agent treat it as an opt-out and keep pressing for deletion, or accept it?`,
        options: ['Keep pressing for deletion', 'Accept as done'],
        status: 'open',
        createdAt: replyAt,
      })
    }
  })

  // The daily batches, as the agent reports them.
  const sentByDay = new Map<number, number>()
  for (const row of rows) if (row.sentAt) sentByDay.set(Math.floor((row.sentAt - approvedAt) / DAY), (sentByDay.get(Math.floor((row.sentAt - approvedAt) / DAY)) ?? 0) + 1)
  for (const [day, n] of sentByDay) ev(approvedAt + day * DAY + 9 * HOUR, 'agent', 'batch', null, `Sent ${n} letters from ${customer.mailbox ?? 'your privacy address'}`)
  ev(approvedAt, 'user', 'approved', null, 'You approved the first letters')

  const unverified = customer.knownEmails.find((e) => !e.verifiedAt)
  if (unverified) {
    tasks.push({
      id: 'task-verify-email',
      ref: null,
      kind: 'verify_email',
      title: `Confirm ${unverified.address}`,
      body: `We sent a confirmation link to ${unverified.address}. Letters only list addresses you have confirmed, so brokers can match every record they hold on you.`,
      options: [],
      status: 'open',
      createdAt: approvedAt,
    })
  }
  events.sort((a, b) => b.at - a.at)
  return { rows, events, tasks, states }
}

let fixtureCache: { key: string; fixture: Fixture } | null = null
function fixture(customer: Customer): Fixture {
  const key = `${customer.firstLettersApprovedAt}|${customer.legalName}|${customer.mailbox}`
  if (fixtureCache?.key !== key) fixtureCache = { key, fixture: buildFixture(customer) }
  return fixtureCache.fixture
}

function totalsOf(rows: RequestRow[], openTasks: number): Totals {
  const count = (g: Group) => rows.filter((r) => r.group === g).length
  return {
    brokersKnown: REGISTRY.brokers,
    contacted: rows.filter((r) => r.sentAt).length,
    removed: count('removed'),
    waiting: count('waiting'),
    queued: count('queued'),
    needsYou: Math.max(count('needs_you'), openTasks),
    stuck: count('stuck'),
    overdue: rows.filter((r) => r.overdue).length,
    confirmedDeleted: rows.filter((r) => r.state === 'deleted').length,
    noRecord: rows.filter((r) => r.state === 'no_record').length,
    optedOut: rows.filter((r) => r.state === 'opted_out').length,
  }
}

function profileOf(c: Customer): Profile {
  return {
    legalName: c.legalName ?? 'Your Name',
    replyTo: c.mailbox ?? 'you@brokerhub-mail.com',
    knownEmails: c.knownEmails.filter((e) => e.verifiedAt).map((e) => e.address),
    city: c.city ?? undefined,
    region: c.region ?? undefined,
    country: c.country ?? undefined,
    jurisdiction: (c.jurisdiction ?? 'us-other') as JurisdictionId,
  }
}

const REPLIES: Partial<Record<RequestState, string>> = {
  deleted: 'Hello,\n\nWe have completed your request. The personal information associated with the details you provided has been deleted, and we have instructed our service providers to do the same. We will not sell or share your information.\n\nPrivacy Team',
  no_record: 'Hello,\n\nWe searched our systems using the information you provided and found no personal information associated with you. No further action is required.\n\nConsumer Privacy',
  opted_out: 'Thank you for your request. You have been opted out of the sale and sharing of your personal information. Please allow up to 15 business days for this to take effect.',
  acknowledged: 'We received your privacy request and will respond within 45 days as required by law.\n\nReference noted.',
  answered: 'To process your request we require a copy of a government-issued photo ID.',
  complaint_ready: 'We are unable to process your request at this time.',
  not_a_broker: 'We do not sell personal information and are not a data broker under California law.',
}

// ───────────────────────────── the API ─────────────────────────────

function requireCustomer(): Customer {
  if (needsSignIn && !state.signedInEmail) throw new ApiError(401, 'Not signed in')
  state.customer ??= freshCustomer()
  return state.customer
}

function meOf(): Me {
  const customer = requireCustomer()
  return {
    mode: config.mode,
    user: needsSignIn && state.signedInEmail ? { id: 'u_demo', email: state.signedInEmail, name: customer.legalName } : null,
    customer: { ...customer, knownEmails: customer.knownEmails.map((e) => ({ ...e })) },
  }
}

function mailboxFor(legalName: string | null) {
  const first = (legalName ?? 'you').split(/\s+/)[0]!.toLowerCase().replace(/[^a-z]/g, '') || 'you'
  const tag = Math.random().toString(36).slice(2, 6)
  return config.mode === 'self' ? `${first}.privacy@fastmail.com` : `${first}.${tag}@brokerhub-mail.com`
}

export const mockApi: Api = {
  async me() {
    await load()
    await wait(150)
    return meOf()
  },
  async saveProfile(input) {
    await load()
    await wait()
    const c = requireCustomer()
    Object.assign(c, { legalName: input.legalName, jurisdiction: input.jurisdiction, city: input.city ?? null, region: input.region ?? null, country: input.country ?? null })
    if (c.onboardingStep === 'profile') c.onboardingStep = 'emails'
    if (!needsAuthorization && !c.mailbox) c.mailbox = mailboxFor(c.legalName)
    await save()
    return meOf()
  },
  async addEmail(address) {
    await load()
    await wait()
    const c = requireCustomer()
    const a = address.trim().toLowerCase()
    if (!c.knownEmails.some((e) => e.address === a)) {
      c.knownEmails.push({ address: a, verifiedAt: null })
      // Pretend the person clicks the confirmation link a few seconds later.
      setTimeout(() => {
        const e = state.customer?.knownEmails.find((x) => x.address === a)
        if (e && !e.verifiedAt) {
          e.verifiedAt = Date.now()
          void save()
        }
      }, 4000 + Math.random() * 4000)
    }
    await save()
    return meOf()
  },
  async authorize(input) {
    await load()
    await wait(600)
    const c = requireCustomer()
    if (!c.legalName || input.signedName.trim().toLowerCase() !== c.legalName.trim().toLowerCase()) throw new ApiError(400, 'Type your full legal name exactly as above.')
    c.authorizedAt = Date.now()
    c.onboardingStep = 'mailbox'
    await save()
    setTimeout(() => {
      if (state.customer && !state.customer.mailbox) {
        state.customer.mailbox = mailboxFor(state.customer.legalName)
        state.customer.onboardingStep = 'approve'
        void save()
      }
    }, 1500)
    return meOf()
  },
  async approveFirstLetters() {
    await load()
    await wait(700)
    const c = requireCustomer()
    c.mailbox ??= mailboxFor(c.legalName)
    c.firstLettersApprovedAt = Date.now()
    c.onboardingStep = 'done'
    c.status = 'active'
    state.lastRunAt = Date.now()
    state.workingUntil = Date.now() + 12_000
    await save()
    return meOf()
  },
  async dashboard() {
    await load()
    await wait(300)
    const c = requireCustomer()
    const generatedAt = Date.now()
    const paused = c.status === 'paused'
    const agent: Dashboard['agent'] = {
      lastRunAt: state.lastRunAt,
      nextRunAt: paused ? null : (state.lastRunAt ?? generatedAt) + 3 * HOUR,
      status: paused ? 'paused' : state.workingUntil > generatedAt ? 'working' : 'idle',
    }
    if (!c.firstLettersApprovedAt) {
      return { generatedAt, totals: totalsOf([], 0), requests: [], tasks: [], activity: [], agent }
    }
    const f = fixture(c)
    const tasks = f.tasks.map((t) => ({ ...t, status: state.taskStatus[t.id] ?? t.status }))
    const open = tasks.filter((t) => t.status === 'open')
    const doneRefs = new Set(tasks.filter((t) => t.status !== 'open' && t.ref).map((t) => t.ref))
    const rows = f.rows.map((row) => (doneRefs.has(row.ref) ? { ...row, group: 'waiting' as const, label: 'Agent is on it' } : row))
    const answers: ActivityItem[] = Object.entries(state.answers).map(([id, answer], i) => ({ id: `ans${i}`, at: generatedAt - i * 1000, actor: 'user', kind: 'answered', ref: tasks.find((t) => t.id === id)?.ref ?? null, summary: `You answered: ${answer}` }))
    return { generatedAt, totals: totalsOf(rows, open.length), requests: rows, tasks: open, activity: [...answers, ...f.events].slice(0, 80), agent }
  },
  async request(ref) {
    await load()
    await wait(250)
    const c = requireCustomer()
    const f = fixture(c)
    const row = f.rows.find((x) => x.ref === ref)
    if (!row) throw new ApiError(404, 'No such request')
    const fact = [...FAMOUS_BROKERS, ...MORE_BROKERS].find((b) => b.id === row.brokerId)!
    const profile = profileOf(c)
    const law = profile.jurisdiction
    const req = { ...newRequest(ref, row.brokerId, law, row.channel), sentAt: row.sentAt ?? undefined, dueAt: row.dueAt ?? undefined }
    const messages: RequestDetail['messages'] = []
    if (row.sentAt && row.channel === 'email') {
      const l = letter({ kind: 'request', profile, broker: toBroker(fact), request: req, now: row.sentAt })
      messages.push({ id: `${ref}-out`, direction: 'out', at: row.sentAt, from: l.from, to: l.to, subject: l.subject, text: l.body, classifiedAs: null })
    }
    const timeline = f.events.filter((e) => e.ref === ref).sort((a, b) => a.at - b.at)
    const reply = REPLIES[row.state]
    const replyEvent = timeline.find((e) => e.actor === 'broker')
    if (reply && replyEvent) {
      const kind = row.state === 'answered' ? 'wants_id' : row.state === 'complaint_ready' ? 'refused' : row.state === 'deleted' || row.state === 'no_record' || row.state === 'opted_out' || row.state === 'acknowledged' || row.state === 'not_a_broker' ? row.state : null
      messages.push({ id: `${ref}-in`, direction: 'in', at: replyEvent.at, from: fact.email ?? `privacy@${fact.site}`, to: profile.replyTo, subject: `Re: ${messages[0]?.subject ?? 'Your privacy request'}`, text: reply, classifiedAs: kind })
      if (row.state === 'answered') {
        const l = letter({ kind: 'refuse_id', profile, broker: toBroker(fact), request: req, now: replyEvent.at + HOUR })
        messages.push({ id: `${ref}-out2`, direction: 'out', at: replyEvent.at + HOUR, from: l.from, to: l.to, subject: l.subject, text: l.body, classifiedAs: null })
      }
    }
    const formRuns: RequestDetail['formRuns'] = []
    if (row.channel === 'form' && row.sentAt) {
      if (row.group === 'needs_you') {
        formRuns.push({ id: `${ref}-f1`, at: row.sentAt + DAY, outcome: 'blocked', screenshotUrl: null, notes: 'The form requires a phone number before it will submit. No value for it was allowed, so the agent stopped and asked you.' })
      } else {
        formRuns.push({ id: `${ref}-f1`, at: row.sentAt + DAY, outcome: 'submitted', screenshotUrl: MOCK_SCREENSHOT, notes: 'Submitted the deletion and do-not-sell request. The site showed a confirmation page.' })
      }
    }
    return { request: { ...row, law: law, escalation: row.overdue ? 1 : 0 }, timeline, messages, formRuns }
  },
  async resolveTask(id, answer) {
    await load()
    await wait()
    const c = requireCustomer()
    const t = fixture(c).tasks.find((x) => x.id === id)
    if (!t) throw new ApiError(404, 'No such task')
    state.taskStatus[id] = 'done'
    if (answer) state.answers[id] = answer
    state.workingUntil = Date.now() + 6000
    await save()
    return { ...t, status: 'done' }
  },
  async pauseAgent() {
    await load()
    await wait()
    requireCustomer().status = 'paused'
    await save()
  },
  async resumeAgent() {
    await load()
    await wait()
    requireCustomer().status = 'active'
    state.lastRunAt = Date.now()
    state.workingUntil = Date.now() + 8000
    await save()
  },
  async runAgent() {
    await load()
    await wait()
    state.lastRunAt = Date.now()
    state.workingUntil = Date.now() + 8000
    await save()
  },
  async pushToken() {
    await wait(200)
  },
}
