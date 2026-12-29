// In-memory Sepia API with realistic fixtures (real broker names and registry stats from packages/broker-data,
// letters rendered by @sepia/core). Lets the whole app run with EXPO_PUBLIC_API_MOCK=1 and no backend.
//
// It follows the contract's tenancy rules so the UI is exercised against the real semantics:
// - every customer route acts on the caller's own profile, or the one in X-Sepia-Profile (read from the same
//   active-profile store the HTTP client sends from), and refuses (403) anything that is not yours or a dependent you
//   manage as owner/admin;
// - other adults in the household are visible only as progress totals.

import { Platform } from 'react-native'
import { LAWS, letter, MAX_PEOPLE, newRequest, type Broker, type JurisdictionId, type Profile, type RequestState } from '@sepia/core'
import { AcceptInviteInput, EXPORTS_PER_HOUR, MARKETING_CONSENT_WORDING, productId, REMOVED_DEPENDENT_DAYS, VIEW_LINK_DAYS, type AuthorizationView, type MarketingConsent, type NotificationChoices, type ActivityItem, type BillingStatus, type Dashboard, type Group, type Household, type HouseholdMember, type HouseholdRole, type LetterPreview, type Me, type MessageDetail, type MessageRow, type RequestDetail, type RequestRow, type RequestStanding, type SharedView, type StillBilled, type Task, type Totals } from '@sepia/contracts'
import { FAMOUS_BROKERS, MORE_BROKERS, REGISTRY, type BrokerFact } from '../data/brokerFacts'
import { LETTER_COUNTS } from '../data/letterCompanies'
import { config, needsAuthorization, needsSignIn } from '../lib/config'
import { deliverText } from '../lib/files'
import { signedDate } from '../lib/format'
import { kv } from '../lib/storage'
import { getActiveProfile } from './profile'
import { mockProgress, mockReport, mockUpdate, type MockWork } from './mock-progress'
import { mockCaseTasks, mockPaste } from './mock-case'
import { MOCK_SCREENSHOT, mockAnswerListing, mockHints, mockPeopleSearchReport, mockPeopleSearchTasks, mockRescan, mockResolvePeopleSearchTask, mockSaveHints } from './mock-people-search'
import { inScene, sceneReads } from './mock-scenes'
import { ApiError, type Api, type Customer } from './types'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const KEY = 'sepia.mock.v3'
export { MOCK_SCREENSHOT }
/** The signed-in user's own profile id. */
export const MOCK_ME = 'prf_5e1f0000000000000000000000000001'
/** Open /invite?token=<this> to try accepting an invite in mock mode. */
export const MOCK_INVITE_TOKEN = 'demo-invite-7Kq2xP9mW4rT'

interface ProfileState {
  customer: Customer
  /** The authorization in force, exactly as signed, and every signature and withdrawal before it. */
  authorization?: { signedAt: number; signedName: string; text: string } | null
  authHistory?: AuthorizationView['history']
  /** Dates of name changes (the API allows a few in 90 days). */
  nameChanges?: number[]
  taskStatus: Record<string, Task['status']>
  answers: Record<string, string>
  /** Recorded from a request's own page, by ref: a broker's answer, or the day a complaint was filed. */
  recorded?: Record<string, { answer: string; at: number }[]>
  lastRunAt: number | null
  workingUntil: number
}

type Totals4 = NonNullable<HouseholdMember['totals']>

interface MockMember {
  profileId: string
  /** For adults who are not you: their name and totals as the server would report them. */
  name: string | null
  role: HouseholdRole
  kind: 'adult' | 'dependent'
  status: 'invited' | 'active'
  inviteEmail: string | null
  relationship?: 'child' | 'managed_adult'
  totals?: Totals4 | null
  onboardingStep?: HouseholdMember['onboardingStep']
  /** A dependent removed from the household whose data is still held. */
  removedAt?: number
}

interface MockHousehold {
  id: string
  name: string
  plan: Household['plan']
  seats: number
  members: MockMember[]
}

interface MockState {
  signedInEmail: string | null
  profiles: Record<string, ProfileState>
  household: MockHousehold | null
  /** Export times per profile, for the same 3-per-hour limit the API enforces. */
  exports?: Record<string, number[]>
  /** The account's plan, for the fake store (EXPO_PUBLIC_MOCK_BILLING=live). */
  /** `owed`: they have none now, and the one they had can still be charged. */
  billing?: { people: number; since: number; code?: boolean; owed?: StillBilled['why'] }
  /** Product updates: the account's consent records, newest last (append-only, like the API). */
  marketing?: { optedIn: boolean; source: 'signup' | 'settings'; at: number; wordingVersion: string | null }[]
  /** Email about progress and things that need you (on unless turned off), and how often. */
  emailOff?: boolean
  choices?: Pick<NotificationChoices, 'pace' | 'discreet' | 'push'>
  /** When the progress page was last looked at, by profile. */
  progressSeen?: Record<string, number>
  /** Other devices were signed out from this one. */
  otherSessionsEnded?: boolean
  /** A managed adult's private link: who it is for and whether they pressed stop. */
  viewLink?: { profileId: string; createdAt: number; stoppedAt: number | null }
}

const demoCustomer = (approvedAt: number, who: { legalName: string; emails: string[]; mailbox: string; city?: string }): Customer => ({
  legalName: who.legalName,
  jurisdiction: 'us-ca',
  city: who.city ?? 'Oakland',
  region: 'CA',
  country: 'US',
  knownEmails: who.emails.map((address, i) => ({ address, verifiedAt: i < 2 ? approvedAt - DAY : null })),
  lettersEmails: 0, // counted in meOf()
  mailbox: who.mailbox,
  status: 'active',
  onboardingStep: 'done',
  firstLettersApprovedAt: approvedAt,
  authorizedAt: needsAuthorization ? approvedAt - HOUR : null,
  authorizationRevokedAt: null,
})

const freshCustomer = (patch: Partial<Customer> = {}): Customer => ({
  legalName: null,
  jurisdiction: null,
  city: null,
  region: null,
  country: null,
  knownEmails: [],
  lettersEmails: 0, // counted in meOf()
  mailbox: null,
  status: 'onboarding',
  onboardingStep: 'profile',
  firstLettersApprovedAt: null,
  authorizedAt: null,
  authorizationRevokedAt: null,
  ...patch,
})

const profileState = (customer: Customer, extra: Partial<ProfileState> = {}): ProfileState => ({ customer, taskStatus: {}, answers: {}, lastRunAt: null, workingUntil: 0, ...extra })

function initialState(): MockState {
  if (config.mockStart === 'dashboard') {
    const approvedAt = Date.now() - 38 * DAY
    const mayaAt = Date.now() - 12 * DAY
    return {
      signedInEmail: 'jordan.rivera@example.com',
      profiles: {
        [MOCK_ME]: profileState(demoCustomer(approvedAt, { legalName: 'Jordan Rivera', emails: ['jordan.rivera@example.com', 'jrivera@example.org', 'jordan@riverastudio.co'], mailbox: 'jordan.k7x2@sepia-mail.com' }), { lastRunAt: Date.now() - 47 * 60_000 }),
        ['prf_5e1f0000000000000000000000000003']: profileState({ ...demoCustomer(mayaAt, { legalName: 'Maya Rivera', emails: [], mailbox: 'maya.q3n8@sepia-mail.com' }) }, { lastRunAt: Date.now() - 2 * HOUR }),
      },
      household: {
        id: 'hh_demo',
        name: 'The Rivera household',
        plan: 'sepia',
        seats: 4,
        members: [
          { profileId: MOCK_ME, name: null, role: 'owner', kind: 'adult', status: 'active', inviteEmail: null },
          { profileId: 'prf_5e1f0000000000000000000000000002', name: 'Sam Rivera', role: 'admin', kind: 'adult', status: 'active', inviteEmail: null, totals: { contacted: 212, removed: 131, waiting: 74, needsYou: 2 }, onboardingStep: 'done' },
          { profileId: 'prf_5e1f0000000000000000000000000003', name: null, role: 'member', kind: 'dependent', status: 'active', inviteEmail: null, relationship: 'child' },
          { profileId: 'prf_5e1f0000000000000000000000000004', name: 'Rosa Rivera', role: 'member', kind: 'dependent', status: 'active', inviteEmail: null, relationship: 'managed_adult' },
        ],
      },
    }
  }
  return { signedInEmail: null, profiles: {}, household: null }
}

let state: MockState = initialState()
let loaded: Promise<void> | null = null
function load() {
  loaded ??= kv.get<MockState>(KEY).then((saved) => {
    if (saved && saved.profiles) state = { ...initialState(), ...saved }
    // Keep the ?demo=dashboard seed across reloads and deep links that drop the query string.
    else if (config.mockStart === 'dashboard') void kv.set(KEY, state)
  })
  return loaded
}
const save = () => kv.set(KEY, state)

const wait = (ms = 250 + Math.random() * 350) => new Promise((r) => setTimeout(r, ms))

/** The sign-in email is not put into letters: the person adds it (one tap, no confirmation link) or leaves it out. */
function ensureOwnProfile(_email: string | null): ProfileState {
  return (state.profiles[MOCK_ME] ??= profileState(freshCustomer()))
}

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
    ensureOwnProfile(state.signedInEmail)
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
    fixtureCache.clear()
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

const LABEL: Record<RequestState, [string, Group, RequestStanding]> = {
  draft: ['Queued', 'queued', 'queued'],
  sent: ['Request sent', 'waiting', 'waiting'],
  acknowledged: ['Broker acknowledged', 'waiting', 'waiting'],
  answered: ['We answered the broker', 'waiting', 'waiting'],
  form_needed: ['Filling their web form', 'working', 'with_sepia'],
  verify_needed: ['Confirming the request', 'working', 'with_sepia'],
  complaint_ready: ['In your complaint packet', 'stuck', 'escalated'],
  complaint_filed: ['Complaint filed', 'closed', 'closed'],
  stuck: ['We could not finish this one', 'stuck', 'unreachable'],
  deleted: ['Broker says deleted', 'removed', 'deleted'],
  no_record: ['No record found', 'closed', 'no_record'],
  no_answer: ['No answer (no law requires one)', 'closed', 'closed'],
  refused: ['Refused (no law requires it)', 'closed', 'closed'],
  opted_out: ['Opted out', 'removed', 'opted_out'],
  not_a_broker: ['Not a data broker', 'off', 'off'],
  bounced: ['Could not reach the broker', 'stuck', 'unreachable'],
  skipped: ['Skipped', 'off', 'off'],
}

/** What a person can say an unclear reply meant, as the API offers it (apps/api cards.ts), and what each does. */
const REPLY_OUTCOMES: Record<string, string> = {
  'They deleted my data': 'The request is closed as deleted.',
  'They hold nothing on me': 'The request is closed as "no data held". That is not counted as a deletion.',
  'They refused': 'Sepia answers the refusal once. A second refusal goes into a complaint packet you can file.',
  'They want more information': 'Sepia answers with the details you already gave. It never adds new ones.',
  'They want an ID document': 'Sepia answers that it will not send one, and asks again.',
  'They want their web form used': "Sepia fills in the broker's form itself.",
  'Skip this broker': 'Sepia stops writing to this company.',
}
const REPLY_STATE: Record<string, RequestState> = { 'They deleted my data': 'deleted', 'They hold nothing on me': 'no_record', 'They refused': 'answered', 'They want more information': 'answered', 'They want an ID document': 'answered', 'They want their web form used': 'form_needed', 'Skip this broker': 'skipped', 'I submitted it myself': 'sent', 'I filed it': 'complaint_filed' }

/** Answers that make Sepia write to the broker at once. The API refuses them while it may not act (answers.ts). */
const SENDS = new Set(['They refused', 'They want more information', 'They want an ID document', 'They want their web form used'])
const FILED = 'I filed the complaint'
const CLOSING: Record<string, string> = { 'They deleted my data': REPLY_OUTCOMES['They deleted my data']!, 'They hold nothing on me': REPLY_OUTCOMES['They hold nothing on me']! }

const REGULATOR = LAWS['us-ca'].regulator
/** The demo's one complaint packet. */
const MOCK_PACKET = 'cmp_demo'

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
    const [label0, group0, standing0] = LABEL[s.state]
    let label = label0
    let group = group0
    let standing = standing0
    // An open card about a request is what makes it wait on the person. The complaint card is about a packet, not one
    // request, so (as on the server) a refused request stays with the stuck ones.
    if (s.task === 'form_blocked' || s.task === 'unclear_reply') {
      group = 'needs_you'
      standing = 'needs_you'
      label = `Needs you: ${label0.charAt(0).toLowerCase()}${label0.slice(1)}`
    }
    const overdue = !!(dueAt && dueAt < Date.now() && group === 'waiting')
    const channel = s.channel ?? 'email'
    rows.push({ ref, brokerId: b.id, broker: name, site: b.site, state: s.state, label, group, channel, sentAt, dueAt: group === 'removed' || group === 'off' ? null : dueAt, overdue, standing })
    states.set(ref, s.state)

    if (sentAt && channel === 'email') ev(sentAt, 'agent', 'letter_sent', ref, `Sent the deletion letter to ${name}`)
    if (sentAt && channel === 'form') ev(sentAt, 'agent', 'form_started', ref, `${name} only takes requests through its web form. Your agent fills it in.`)
    const replyAt = sentAt && s.reply !== undefined ? sentAt + s.reply * DAY + 3 * HOUR : null
    if (replyAt) {
      const says: Partial<Record<RequestState, string>> = {
        deleted: 'says deleted',
        no_record: 'says it found no record of you',
        opted_out: 'opted you out (deletion still asked)',
        acknowledged: 'acknowledged the request',
        answered: 'asked for ID. Your agent refused and answered',
        complaint_ready: 'refused twice',
        bounced: 'address bounced',
        not_a_broker: 'says it is not a data broker',
      }
      if (channel === 'form' && s.state === 'deleted') {
        ev(sentAt! + DAY, 'agent', 'form_submitted', ref, `Submitted ${name}'s web form. Their page confirmed it.`)
      }
      const line = says[s.state]
      if (line) ev(replyAt, 'broker', 'reply', ref, `${name}: ${line}`)
    }
    if (s.overdue && dueAt) ev(dueAt + HOUR, 'agent', 'reminder_sent', ref, `${name}: the deadline passed. Sent reminder.`)
    if (s.task === 'form_blocked') {
      ev((sentAt ?? approvedAt) + 2 * DAY, 'agent', 'form_failed', ref, `${name}'s form could not be completed. Asked you.`)
      tasks.push({
        id: `task-form-${ref}`,
        ref,
        kind: 'form_blocked',
        title: `${name}'s web form needs you`,
        body: `${name} only takes deletion requests through its web form, and your agent could not complete it. You can submit it yourself, or skip ${name}.`,
        options: ['I submitted it myself', 'Skip this broker'],
        status: 'open',
        createdAt: (sentAt ?? approvedAt) + 2 * DAY,
        messageId: null,
        link: b.site ? { label: `Open ${name}'s page`, url: `https://${b.site}` } : null,
        outcomes: { 'I submitted it myself': 'Sepia marks the request as sent today and watches for the answer.', 'Skip this broker': 'Sepia stops writing to this company.' },
      })
    }
    if (s.task === 'unclear_reply' && replyAt) {
      ev(replyAt, 'broker', 'reply', ref, `${name} replied. Your agent could not tell what it means.`)
      tasks.push({
        id: `task-unclear-${ref}`,
        ref,
        kind: 'unclear_reply',
        title: `${name} sent a reply that needs you`,
        body: `${name} replied and your agent could not tell what the reply means. Read it, then say what it says. Sepia does the rest.`,
        options: Object.keys(REPLY_OUTCOMES),
        status: 'open',
        createdAt: replyAt,
        messageId: `${ref}-in`,
        link: null,
        outcomes: REPLY_OUTCOMES,
      })
    }
    if (s.state === 'complaint_ready' && replyAt) {
      // One packet per regulator, and one card for it (the API's complaints.ts). The demo has one refused request.
      tasks.push({
        id: `task-complaint-${ref}`,
        ref: null,
        kind: 'complaint',
        title: '1 company did not comply: your complaint packet is ready',
        body: `For the ${REGULATOR.name}. The packet holds the full record: what you asked, when, every letter, the delivery records and their replies. You file it yourself at ${REGULATOR.url}. Sepia never files in your name. Open the packet, file it, then tell us.`,
        options: ['I filed it', 'Not now'],
        status: 'open',
        createdAt: replyAt + DAY,
        messageId: null,
        link: { label: `Open the ${REGULATOR.name}'s complaint page`, url: REGULATOR.url },
        outcomes: { 'I filed it': 'Sepia records that you filed it and closes the requests in the packet as "complaint filed".', 'Not now': 'Nothing is filed. The packet is kept, and Sepia asks again in 30 days.' },
      })
    }
  })

  // The daily batches, as the agent reports them.
  const sentByDay = new Map<number, number>()
  for (const row of rows) if (row.sentAt) sentByDay.set(Math.floor((row.sentAt - approvedAt) / DAY), (sentByDay.get(Math.floor((row.sentAt - approvedAt) / DAY)) ?? 0) + 1)
  for (const [day, n] of sentByDay) ev(approvedAt + day * DAY + 9 * HOUR, 'agent', 'batch', null, `Sent ${n} letters from ${customer.mailbox ?? 'your privacy address'}`)
  ev(approvedAt, 'user', 'approved', null, 'You approved the first letters')

  events.sort((a, b) => b.at - a.at)
  return { rows, events, tasks, states }
}

/** The fixture's rows after the person's answers: an answered card changes its request as the API would. */
function rowsOf(p: ProfileState, f: Fixture): RequestRow[] {
  return f.rows.map((row) => {
    const task = f.tasks.find((t) => t.ref === row.ref || t.id === `task-complaint-${row.ref}`)
    const recorded = p.recorded?.[row.ref]?.find((x) => x.answer in CLOSING)?.answer
    if (!recorded && (!task || (p.taskStatus[task.id] ?? task.status) === 'open')) return row
    const next = REPLY_STATE[recorded ?? p.answers[task?.id ?? ''] ?? ''] ?? row.state
    const [label, group, standing] = LABEL[next]
    return { ...row, state: next, label, group, standing, dueAt: group === 'removed' || group === 'off' ? null : row.dueAt }
  })
}

const fixtureCache = new Map<string, Fixture>()
function fixture(customer: Customer): Fixture {
  const key = `${customer.firstLettersApprovedAt}|${customer.legalName}|${customer.mailbox}`
  let f = fixtureCache.get(key)
  if (!f) {
    f = buildFixture(customer)
    fixtureCache.set(key, f)
  }
  return f
}


function totalsOf(rows: RequestRow[], _openTasks: number): Totals {
  const count = (g: Group) => rows.filter((r) => r.group === g).length
  const standing = (x: RequestStanding) => rows.filter((r) => r.standing === x).length
  return {
    brokersKnown: REGISTRY.brokers,
    contacted: rows.filter((r) => r.sentAt).length,
    removed: count('removed'),
    waiting: count('waiting'),
    queued: count('queued'),
    needsYou: count('needs_you'),
    stuck: count('stuck'),
    overdue: rows.filter((r) => r.overdue).length,
    confirmedDeleted: rows.filter((r) => r.state === 'deleted').length,
    noRecord: rows.filter((r) => r.state === 'no_record').length,
    optedOut: rows.filter((r) => r.state === 'opted_out').length,
    withSepia: standing('with_sepia'),
    unreachable: standing('unreachable'),
    escalated: standing('escalated'),
    ended: standing('closed'),
  }
}

function profileOf(c: Customer): Profile {
  return {
    legalName: c.legalName ?? 'Your Name',
    replyTo: c.mailbox ?? 'you@sepia-mail.com',
    knownEmails: c.knownEmails.filter((e) => e.verifiedAt && e.letters !== false).map((e) => e.address),
    city: c.city ?? undefined,
    region: c.region ?? undefined,
    country: c.country ?? undefined,
    jurisdiction: (c.jurisdiction ?? 'us-other') as JurisdictionId,
  }
}

const UNCLEAR_REPLY = 'Hello,\n\nYour preferences have been updated. For details see https://privacy.example.com/preferences.\n\nCustomer Care'

const REPLIES: Partial<Record<RequestState, string>> = {
  deleted: 'Hello,\n\nWe have completed your request. The personal information associated with the details you provided has been deleted, and we have instructed our service providers to do the same. We will not sell or share your information.\n\nPrivacy Team',
  no_record: 'Hello,\n\nWe searched our systems using the information you provided and found no personal information associated with you. No further action is required.\n\nConsumer Privacy',
  opted_out: 'Thank you for your request. You have been opted out of the sale and sharing of your personal information. Please allow up to 15 business days for this to take effect.',
  acknowledged: 'We received your privacy request and will respond within 45 days as required by law.\n\nReference noted.',
  answered: 'To process your request we require a copy of a government-issued photo ID.',
  complaint_ready: 'We are unable to process your request at this time.',
  not_a_broker: 'We do not sell personal information and are not a data broker under California law.',
}


// ───────────────────────────── tenancy ─────────────────────────────

function requireUser() {
  if (needsSignIn && !state.signedInEmail) throw new ApiError(401, 'Not signed in', 'unauthorized')
}

function myMember(): MockMember | null {
  return state.household?.members.find((m) => m.profileId === MOCK_ME) ?? null
}

const canAdmin = (m: MockMember | null) => !!m && (m.role === 'owner' || m.role === 'admin')

/** The profile this request acts on: yours, or the X-Sepia-Profile one if you may act on it. */
function current(asked?: string | null): { id: string; p: ProfileState } {
  requireUser()
  const header = asked === undefined ? getActiveProfile() : asked
  if (!header || header === MOCK_ME) return { id: MOCK_ME, p: ensureOwnProfile(state.signedInEmail) }
  if (!needsSignIn) throw new ApiError(404, 'Not available in self mode', 'not_available_in_self_mode')
  const target = state.household?.members.find((m) => m.profileId === header)
  if (!target) throw new ApiError(403, 'You cannot open that profile.', 'profile_forbidden')
  if (target.kind !== 'dependent') throw new ApiError(403, "Other adults' details are private.", 'profile_forbidden')
  if (!canAdmin(myMember())) throw new ApiError(403, 'Only owners and admins manage dependents.', 'profile_forbidden')
  const p = (state.profiles[header] ??= profileState(freshCustomer({ legalName: target.name })))
  return { id: header, p }
}

function requireCustomer(): Customer {
  return current().p.customer
}

function meOf(): Me {
  const { p } = current()
  const own = state.profiles[MOCK_ME]?.customer
  return {
    mode: config.mode,
    user: needsSignIn && state.signedInEmail ? { id: 'u_demo', email: state.signedInEmail, name: own?.legalName ?? null } : null,
    customer: { ...p.customer, knownEmails: p.customer.knownEmails.map((e) => ({ ...e })), lettersEmails: p.customer.knownEmails.filter((e) => e.verifiedAt && e.letters !== false).length },
    notifications: { pace: 'right', discreet: false, push: { needsYou: true, results: false }, timeZone: { name: 'America/Los_Angeles', known: true }, trouble: null, ...state.choices, email: !state.emailOff },
  }
}

const tidy = (v: string) => v.trim().replace(/\s+/g, ' ')
const sameName = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && tidy(a).toLowerCase() === tidy(b).toLowerCase()
/** A stand-in for the server's sha256: stable for the same text, different for another. */
const hashOf = (text: string) => {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0
  return h.toString(16).padStart(8, '0').repeat(8)
}

/** The authorization as the API writes it (apps/api/src/authorization.ts), so the screens show the real wording. */
function mockAuthorizationText(legalName: string, jurisdiction: JurisdictionId | null, guardian: { name: string; relationship: 'child' | 'managed_adult' | null } | null): string {
  const law = LAWS[jurisdiction ?? 'us-other']
  const person = legalName || '[full legal name]'
  const g = guardian
  const role = law.binding ? `as ${g ? `${person}'s` : 'my'} authorized agent under the ${law.name} and other privacy laws that apply` : `on ${g ? `${person}'s` : 'my'} behalf`
  const purpose = `for the purpose of asking businesses that collect, sell or share personal information (data brokers and people-search sites) to delete ${g ? `${person}'s` : 'my'} personal information and to stop selling or sharing it`
  const opening = g
    ? `I, ${g.name}, ${g.relationship === 'managed_adult' ? `am authorized by ${person} to act for them` : `am the parent or legal guardian of ${person}`}, and on ${person}'s behalf I authorize Sepia Privacy to act ${role}, ${purpose}.`
    : `I, ${person}, authorize Sepia Privacy to act ${role}, ${purpose}.`
  const whose = g ? `${person}'s` : 'my'
  const date = signedDate(Date.now())
  return [
    'AUTHORIZATION',
    '',
    opening,
    '',
    `Sepia Privacy may, in ${whose} name:`,
    `1. Send deletion and opt-out requests and follow-ups, using fixed letter templates, from a private mailbox it hosts for ${g ? person : 'me'}.`,
    '2. Receive and read replies sent to that mailbox, and answer them.',
    '3. Fill in businesses’ request and opt-out forms with the details I have given it.',
    '4. Confirm requests through verification links the business sends to that mailbox, when the link is on the business’s own website.',
    '5. Prepare the record of a request that was refused or ignored, so that I can file a complaint with a regulator myself. Sepia Privacy does not file complaints.',
    '',
    'Sepia Privacy will not:',
    `• Send or upload any identity document, or ask ${g ? 'for one' : 'me for one'}.`,
    `• Use details I have not given it, or use or share ${whose} details for anything else.`,
    '',
    `I can see everything that is done in the app, pause it at any time, and withdraw this authorization in Settings. Withdrawing it stops all new work in ${whose} name.`,
    '',
    g ? `Signed electronically by ${g.name}, on behalf of ${person}, on ${date}.` : `Signed electronically by ${person} on ${date}.`,
  ].join('\n')
}

function authorizationOf(legalName?: string): AuthorizationView {
  const { id, p } = current()
  const c = p.customer
  const dependent = id !== MOCK_ME
  const guardianName = dependent ? (state.profiles[MOCK_ME]?.customer.legalName ?? null) : null
  const member = state.household?.members.find((m) => m.profileId === id)
  const name = tidy(legalName ?? c.legalName ?? '')
  const text = mockAuthorizationText(name, c.jurisdiction, dependent ? { name: guardianName ?? '[your full legal name]', relationship: member?.relationship ?? null } : null)
  // A profile from the demo seed was "signed" before this session: show it as signed, with its text.
  if (c.authorizedAt && !p.authorization) {
    p.authorization = { signedAt: c.authorizedAt, signedName: guardianName ?? c.legalName ?? '', text: mockAuthorizationText(c.legalName ?? '', c.jurisdiction, dependent ? { name: guardianName ?? '', relationship: member?.relationship ?? null } : null) }
    p.authHistory = [{ kind: 'signed', at: c.authorizedAt, version: 'demo' }]
  }
  return {
    required: needsAuthorization,
    version: 'demo',
    text,
    textHash: hashOf(text),
    signerName: dependent ? guardianName : name || null,
    current: p.authorization ? { signedAt: p.authorization.signedAt, signedName: p.authorization.signedName, version: 'demo', text: p.authorization.text, onBehalfOf: dependent ? c.legalName : null, relationship: dependent ? (member?.relationship ?? null) : null } : null,
    revokedAt: c.authorizationRevokedAt,
    history: p.authHistory ?? [],
  }
}

/** Sign for the active profile; returns the API's refusals for a wrong name or a text that changed. */
function signMock(signedName: string, textHash: string | undefined, legalName?: string) {
  const { p } = current()
  const view = authorizationOf(legalName)
  if (!sameName(signedName, view.signerName)) throw new ApiError(400, 'Type the full legal name exactly as shown.')
  if (!textHash || textHash !== view.textHash) throw new ApiError(409, 'The authorization text has changed since it was shown. Read it again, then sign.', 'authorization_changed')
  const now = Date.now()
  p.authHistory = [...(p.authHistory ?? []), ...(p.authorization ? [{ kind: 'superseded' as const, at: now, version: 'demo' }] : []), { kind: 'signed' as const, at: now, version: 'demo' }]
  p.authorization = { signedAt: now, signedName: tidy(signedName), text: view.text }
  const c = p.customer
  if (legalName) c.legalName = tidy(legalName)
  if (c.authorizationRevokedAt && c.status === 'paused') c.status = c.firstLettersApprovedAt ? 'active' : 'onboarding'
  c.authorizedAt = now
  c.authorizationRevokedAt = null
}

/** Where setup stands, by the API's rule: no email is required, and a finished setup stays finished. */
function stepOf(c: Customer): Customer['onboardingStep'] {
  if (!c.legalName || !c.jurisdiction) return 'profile'
  if (c.firstLettersApprovedAt && c.mailbox) return 'done'
  if (needsAuthorization && !c.authorizedAt) return 'authorize'
  if (!c.mailbox) return 'mailbox'
  return 'approve'
}

function mailboxFor(legalName: string | null) {
  const first = (legalName ?? 'you').split(/\s+/)[0]!.toLowerCase().replace(/[^a-z]/g, '') || 'you'
  const tag = Math.random().toString(36).slice(2, 6)
  return config.mode === 'self' ? `${first}.privacy@fastmail.com` : `${first}.${tag}@sepia-mail.com`
}

// ───────────────────────────── households ─────────────────────────────

function totalsFor(profileId: string): Totals4 | null {
  const p = state.profiles[profileId]
  if (!p?.customer.firstLettersApprovedAt) return p ? { contacted: 0, removed: 0, waiting: 0, needsYou: 0 } : null
  const f = fixture(p.customer)
  const open = f.tasks.filter((t) => (p.taskStatus[t.id] ?? t.status) === 'open').length + mockPeopleSearchTasks(p.customer.firstLettersApprovedAt, p.customer).length
  const t = totalsOf(rowsOf(p, f), open)
  // As the API counts it: open cards, whatever they are about.
  return { contacted: t.contacted, removed: t.removed, waiting: t.waiting, needsYou: open }
}

/** The household as the caller may see it: totals only for other adults, invite emails only for owner/admin. */
function householdView(): Household | null {
  const h = state.household
  if (!h) return null
  const me = myMember()
  const admin = canAdmin(me)
  // As the API has it: the owner, then the others in the order they were added, until the places are taken.
  const active = h.members.filter((m) => !m.removedAt && m.status === 'active')
  const noPlace = new Set(h.plan === 'free' ? [] : active.slice(h.seats).map((m) => m.profileId))
  const members: HouseholdMember[] = h.members
    .filter((m) => !m.removedAt)
    .map((m) => {
      const isMe = m.profileId === MOCK_ME
      const own = state.profiles[m.profileId]
      const dependent = m.kind === 'dependent'
      const canManage = isMe || (dependent && admin)
      const name = isMe || dependent ? (own?.customer.legalName ?? m.name) : m.name
      return {
        profileId: m.profileId,
        // Legal names are for the person, the owner and admins.
        name: m.status === 'invited' || !(isMe || admin) ? null : name,
        role: m.role,
        kind: m.kind,
        status: m.status,
        inviteEmail: m.status === 'invited' && admin ? m.inviteEmail : null,
        isMe,
        canManage,
        onboardingStep: m.status === 'invited' ? null : isMe || dependent ? (own?.customer.onboardingStep ?? 'profile') : (m.onboardingStep ?? null),
        totals: m.status === 'invited' ? null : canManage ? totalsFor(m.profileId) : admin ? (m.totals ?? null) : null,
        ...(canManage && dependent ? { relationship: m.relationship ?? null } : {}),
        ...((isMe || admin) && noPlace.has(m.profileId) ? { covered: false as const } : {}),
      }
    })
  const removed = h.members.filter((m) => m.removedAt).map((m) => ({ profileId: m.profileId, name: state.profiles[m.profileId]?.customer.legalName ?? m.name, removedAt: m.removedAt!, deleteAt: m.removedAt! + REMOVED_DEPENDENT_DAYS * DAY }))
  return { id: h.id, name: h.name, plan: h.plan, seats: h.seats, members, ...(admin ? { removed } : {}) }
}

function requireHousehold(): MockHousehold {
  requireUser()
  if (!needsSignIn) throw new ApiError(404, 'Not available in self mode', 'not_available_in_self_mode')
  if (!state.household) throw new ApiError(404, 'No household', 'no_household')
  return state.household
}

function requireAdmin(): MockHousehold {
  const h = requireHousehold()
  if (!canAdmin(myMember())) throw new ApiError(403, 'Owner or admin only', 'forbidden')
  return h
}

function requireSeat(h: MockHousehold) {
  if (h.members.filter((m) => !m.removedAt).length >= h.seats) throw new ApiError(409, 'Seats full', 'seats_full')
}

/** Ids shaped like the API's: `prf_<32 hex>` for profiles, `inv_<32 hex>` for pending invites, `hh_…` households. */
const newId = (prefix: 'prf' | 'inv' | 'hh') => `${prefix}_${Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('')}`

/** "sam.rivera@x.com" -> "Sam Rivera" */
function nameFromEmail(email: string): string {
  const local = email.split('@')[0] ?? 'Someone'
  const words = local.split(/[._-]+/).filter(Boolean).map((w) => w.replace(/\d+/g, '')).filter(Boolean)
  const out = words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' ')
  return out.includes(' ') ? out : `${out || 'New'} Member`
}

// ───────────────────────────── billing ─────────────────────────────

function mockBillingState(): NonNullable<MockState['billing']> {
  return state.billing ?? (config.mockStart === 'dashboard' && config.mockBilling !== 'code' ? { people: 4, since: Date.now() - 38 * DAY } : { people: 0, since: 0 })
}

/** The fake store's purchase, always yearly: the plan starts now (a bigger or a smaller one replaces the old one at once). */
export async function mockBillingPurchase(people: number, code = false) {
  await load()
  state.billing = { people, since: Date.now(), code }
  if (state.household && myMember()?.role === 'owner') Object.assign(state.household, { plan: 'sepia', seats: people })
  await save()
}

function mockBillingStatus(): BillingStatus {
  const b = mockBillingState()
  const paid = b.people > 0
  const live = config.mockBilling !== 'beta'
  const code = paid && b.code
  const source: BillingStatus['source'] = code ? 'code' : Platform.OS === 'web' ? 'web' : Platform.OS === 'ios' ? 'app_store' : 'play_store'
  return {
    mode: live ? 'live' : 'beta',
    plan: paid ? 'sepia' : 'free',
    people: b.people,
    period: paid && !code ? 'yearly' : null,
    status: paid ? 'active' : b.owed === 'unpaid' ? 'expired' : b.owed ? 'refunded' : 'none',
    source: paid ? source : b.owed ? 'web' : null,
    productId: paid && !code ? productId(b.people) : null,
    pending: null,
    expiresAt: paid ? b.since + (code ? 90 : 365) * DAY : null,
    graceExpiresAt: null,
    willRenew: paid && !code,
    managementUrl: paid && source === 'web' ? 'https://billing.revenuecat.com/manage/demo' : null,
    sandbox: !code,
    removal: !live || paid,
    coveredBy: !live ? 'beta' : paid ? 'own' : null,
    forSale: config.mockBilling === 'live',
    ...(b.owed && !paid ? { stillBilled: [{ why: b.owed, source: 'web' as const }] } : {}),
  }
}

/** One request with its letters, replies and form attempts, from the fixture. */
function requestOf(ref: string): RequestDetail {
  const { p } = current()
  const c = p.customer
  const f = fixture(c)
  const row = rowsOf(p, f).find((x) => x.ref === ref)
  if (!row) throw new ApiError(404, 'No such request', 'not_found')
  const fact = [...FAMOUS_BROKERS, ...MORE_BROKERS].find((b) => b.id === row.brokerId)!
  const profile = profileOf(c)
  const law = profile.jurisdiction
  const req = { ...newRequest(ref, row.brokerId, law, row.channel), sentAt: row.sentAt ?? undefined, dueAt: row.dueAt ?? undefined }
  const messages: RequestDetail['messages'] = []
  if (row.sentAt && row.channel === 'email') {
    const l = letter({ kind: 'request', profile, broker: toBroker(fact), request: req, now: row.sentAt })
    messages.push({ id: `${ref}-out`, direction: 'out', at: row.sentAt, from: l.from, to: l.to, subject: l.subject, text: l.body, classifiedAs: null })
  }
  const recorded = p.recorded?.[ref] ?? []
  const timeline = [
    ...f.events.filter((e) => e.ref === ref),
    ...recorded.map((x, i): ActivityItem => ({ id: `rec-${ref}-${i}`, at: x.at, actor: 'user', kind: x.answer === FILED ? 'complaint_filed' : 'request_updated', ref, summary: x.answer === FILED ? 'You told us you filed a complaint with the regulator yourself.' : `You recorded: ${x.answer}` })),
  ].sort((a, b) => a.at - b.at)
  const original = f.states.get(ref) ?? row.state
  const unclear = f.tasks.some((t) => t.ref === ref && t.kind === 'unclear_reply')
  const reply = unclear ? UNCLEAR_REPLY : REPLIES[original]
  const replyEvent = timeline.find((e) => e.actor === 'broker')
  if (reply && replyEvent) {
    const kind = unclear ? null : row.state === 'answered' ? 'wants_id' : row.state === 'complaint_ready' ? 'refused' : row.state === 'deleted' || row.state === 'no_record' || row.state === 'opted_out' || row.state === 'acknowledged' || row.state === 'not_a_broker' ? row.state : null
    messages.push({ id: `${ref}-in`, direction: 'in', at: replyEvent.at, from: fact.email ?? `privacy@${fact.site}`, to: profile.replyTo, subject: `Re: ${messages[0]?.subject ?? 'Your privacy request'}`, text: reply, classifiedAs: kind })
    if (row.state === 'answered') {
      const l = letter({ kind: 'refuse_id', profile, broker: toBroker(fact), request: req, now: replyEvent.at + HOUR })
      messages.push({ id: `${ref}-out2`, direction: 'out', at: replyEvent.at + HOUR, from: l.from, to: l.to, subject: l.subject, text: l.body, classifiedAs: null })
    }
  }
  const formRuns: RequestDetail['formRuns'] = []
  if (row.channel === 'form' && row.sentAt) {
    if (row.group === 'needs_you') {
      formRuns.push({ id: `${ref}-f1`, at: row.sentAt + DAY, outcome: 'blocked', screenshotUrl: null, notes: 'The form would not submit with the details allowed, so your agent stopped and asked you.' })
    } else {
      formRuns.push({ id: `${ref}-f1`, at: row.sentAt + DAY, outcome: 'submitted', screenshotUrl: MOCK_SCREENSHOT, notes: 'Submitted the deletion and do-not-sell request. The site showed a confirmation page.' })
    }
  }
  const l = LAWS[law]
  const tasks = f.tasks.filter((t) => t.ref === ref && (p.taskStatus[t.id] ?? t.status) === 'open')
  // What the page lets the person record, as the API offers it (apps/api answers.ts `requestAnswers`).
  const answers: Record<string, string> = {}
  if (row.sentAt && !['deleted', 'no_record', 'not_a_broker', 'bounced', 'skipped', 'opted_out'].includes(row.state)) Object.assign(answers, CLOSING)
  // A complaint is filed on its packet: from its card, or from the page of a request that is in it.
  const complaint = row.state === 'complaint_ready' ? { id: MOCK_PACKET, companies: 1 } : null
  return { request: { ...row, law: l.name, escalation: row.overdue ? 1 : 0, jurisdiction: law, binding: l.binding, regulator: l.regulator }, timeline, messages, formRuns, tasks, answers, complaint }
}

/** Pretend the person clicks the confirmation link a few seconds later. */
function confirmLater(c: Customer, address: string) {
  setTimeout(() => {
    const e = c.knownEmails.find((x) => x.address === address)
    if (e && !e.verifiedAt) {
      e.verifiedAt = Date.now()
      void save()
    }
  }, 4000 + Math.random() * 4000)
}

/** The API allows two name changes in 90 days, so an account is not a tool for looking up names. */
function countNameChange(p: ProfileState) {
  const recent = (p.nameChanges ?? []).filter((t) => t > Date.now() - 90 * DAY)
  if (recent.length >= 2) throw new ApiError(429, 'The legal name on this profile was changed several times lately. Write to us and we will help: privacy@sepiaprivacy.com.', 'name_change_limit')
  p.nameChanges = [...recent, Date.now()]
}

// ───────────────────────────── the API ─────────────────────────────

const fixtures: Api = {
  async me() {
    await load()
    await wait(150)
    return meOf()
  },
  async saveProfile(input) {
    await load()
    await wait()
    const { p } = current()
    const c = p.customer
    if (c.legalName && !sameName(c.legalName, input.legalName)) {
      if (c.authorizedAt) throw new ApiError(409, 'The legal name is locked once the authorization is signed.', 'name_locked')
      countNameChange(p)
    }
    Object.assign(c, { legalName: c.authorizedAt && c.legalName ? c.legalName : tidy(input.legalName), jurisdiction: input.jurisdiction, city: input.city ?? null, region: input.region ?? null, country: input.country ?? null })
    if (!needsAuthorization && !c.mailbox) c.mailbox = mailboxFor(c.legalName)
    c.onboardingStep = stepOf(c)
    await save()
    return meOf()
  },
  async setEmailLetters(address, letters) {
    await load()
    const e = requireCustomer().knownEmails.find((x) => x.address === address.trim().toLowerCase())
    if (!e) throw new ApiError(404, 'No such address', 'not_found')
    e.letters = letters
    await save()
    return meOf()
  },
  async addEmail(address) {
    await load()
    await wait()
    const { id, p } = current()
    const c = p.customer
    const a = address.trim().toLowerCase()
    const existing = c.knownEmails.find((e) => e.address === a)
    if (!existing && c.knownEmails.length >= 10) throw new ApiError(400, 'At most 10 addresses', 'too_many_emails')
    // The sign-in email was proven by signing in: no link. Every other address gets one.
    if (id === MOCK_ME && a === state.signedInEmail) {
      if (existing) existing.verifiedAt ??= Date.now()
      else c.knownEmails.push({ address: a, verifiedAt: Date.now() })
    } else if (!existing) {
      c.knownEmails.push({ address: a, verifiedAt: null })
      confirmLater(c, a)
    }
    await save()
    return meOf()
  },
  async removeEmail(address) {
    await load()
    await wait()
    const c = requireCustomer()
    const a = address.trim().toLowerCase()
    if (!c.knownEmails.some((e) => e.address === a)) throw new ApiError(404, 'That address is not on this profile.', 'not_found')
    c.knownEmails = c.knownEmails.filter((e) => e.address !== a)
    await save()
    return meOf()
  },
  async resendEmail(address) {
    await load()
    await wait()
    const c = requireCustomer()
    const a = address.trim().toLowerCase()
    if (!c.knownEmails.some((e) => e.address === a)) throw new ApiError(404, 'That address is not on this profile.', 'not_found')
    confirmLater(c, a)
    return meOf()
  },
  async authorize(input) {
    await load()
    await wait(600)
    const { p } = current()
    const c = p.customer
    signMock(input.signedName, input.textHash)
    c.onboardingStep = stepOf(c)
    await save()
    // The mailbox is created a moment after signing, as on the server.
    setTimeout(() => {
      if (!c.mailbox) {
        c.mailbox = mailboxFor(c.legalName)
        c.onboardingStep = stepOf(c)
        void save()
      }
    }, 1500)
    return meOf()
  },
  // Demo data: the same shape the server returns, from the list and the order this mock "sends" in.
  async letterPreview(): Promise<LetterPreview> {
    await load()
    await wait(200)
    const { id, p } = current()
    const c = p.customer
    const queue = [...FAMOUS_BROKERS, ...MORE_BROKERS].filter((b) => b.email)
    const head = queue[0]
    const guardian = id === MOCK_ME ? null : state.profiles[MOCK_ME]?.customer.legalName
    const agent = c.authorizedAt ? { signedAt: c.authorizedAt, signedBy: guardian ?? c.legalName ?? '', ...(guardian ? { guardian: { name: guardian, relationship: 'child' as const } } : {}) } : undefined
    const l = head && letter({ kind: 'request', broker: toBroker(head), now: Date.now(), request: newRequest('req-3a1f0000', head.id, (c.jurisdiction ?? 'us-other') as JurisdictionId), profile: { ...profileOf(c), ...(agent ? { agent } : {}) } })
    return {
      letter: head && l ? { broker: head.display, site: head.site, from: l.from, to: l.to, subject: l.subject, body: l.body } : null,
      first: queue.slice(0, 20).map((b) => ({ id: b.id, name: b.display, site: b.site })),
      perDay: 20,
      total: queue.length,
    }
  },
  async authorization() {
    await load()
    await wait(150)
    return authorizationOf()
  },
  async previewAuthorization(legalName) {
    await load()
    await wait(150)
    return authorizationOf(legalName)
  },
  async revokeAuthorization() {
    await load()
    await wait(500)
    const { p } = current()
    const c = p.customer
    if (p.authorization || c.authorizedAt) {
      authorizationOf()
      p.authHistory = [...(p.authHistory ?? []), { kind: 'revoked', at: Date.now(), version: 'demo' }]
      p.authorization = null
      c.authorizedAt = null
      c.authorizationRevokedAt = Date.now()
      c.status = 'paused'
    }
    await save()
    return meOf()
  },
  async editProfile(input) {
    await load()
    await wait()
    const c = requireCustomer()
    if (!c.legalName) throw new ApiError(409, 'Add your legal name first.', 'profile_incomplete')
    c.jurisdiction = input.jurisdiction
    if (input.city !== undefined) c.city = input.city?.trim() || null
    if (input.region !== undefined) c.region = input.region?.trim() || null
    if (input.country !== undefined) c.country = input.country?.trim() || null
    await save()
    return meOf()
  },
  async changeName(input) {
    await load()
    await wait(600)
    const { p } = current()
    const c = p.customer
    if (c.legalName === tidy(input.legalName)) return meOf()
    countNameChange(p)
    if (needsAuthorization && c.authorizedAt && !(input.signedName && input.agree)) throw new ApiError(409, 'A new legal name needs a new signature.', 'name_locked')
    if (needsAuthorization && input.signedName && input.agree) signMock(input.signedName, input.textHash, input.legalName)
    else c.legalName = tidy(input.legalName)
    fixtureCache.clear()
    await save()
    return meOf()
  },
  async firstLetters() {
    await load()
    await wait(200)
    const c = requireCustomer()
    const facts = [...FAMOUS_BROKERS, ...MORE_BROKERS].filter((b) => b.email)
    // The same companies the mock dashboard then shows as sent on day one.
    return {
      first: facts.slice(0, 20).map((b) => ({ brokerId: b.id, name: b.display, site: b.site, email: b.email })),
      perDay: 20,
      total: LETTER_COUNTS[c.jurisdiction ?? 'us-ca'] + 39,
      byEmail: LETTER_COUNTS[c.jurisdiction ?? 'us-ca'],
      byForm: 39,
      emails: c.knownEmails.filter((e) => e.verifiedAt).map((e) => e.address),
      unconfirmed: c.knownEmails.filter((e) => !e.verifiedAt).map((e) => e.address),
      removal: mockBillingStatus().removal,
      held: config.mockHeld,
    }
  },
  async approveFirstLetters() {
    await load()
    await wait(700)
    const { p } = current()
    const c = p.customer
    c.mailbox ??= mailboxFor(c.legalName)
    if (c.authorizationRevokedAt) throw new ApiError(409, 'The authorization was withdrawn.', 'authorization_required')
    c.firstLettersApprovedAt = Date.now()
    c.onboardingStep = 'done'
    c.status = 'active'
    p.lastRunAt = Date.now()
    p.workingUntil = Date.now() + 12_000
    await save()
    return meOf()
  },
  async dashboard() {
    await load()
    await wait(300)
    const { p } = current()
    const c = p.customer
    const generatedAt = Date.now()
    const paused = c.status === 'paused'
    const agent: Dashboard['agent'] = {
      lastRunAt: p.lastRunAt,
      nextRunAt: paused ? null : (p.lastRunAt ?? generatedAt) + 3 * HOUR,
      status: paused ? 'paused' : p.workingUntil > generatedAt && !config.mockHeld ? 'working' : 'idle',
      held: config.mockHeld,
    }
    if (!c.firstLettersApprovedAt) {
      return { generatedAt, totals: totalsOf([], 0), requests: [], tasks: [], activity: [], agent }
    }
    const f = fixture(c)
    if (config.mockHeld) {
      // Letters are held: everything is queued, nothing was ever sent, and the feed says no more than what happened.
      const queued = rowsOf(p, f).map((r) => ({ ...r, state: 'draft' as const, label: 'Queued', group: 'queued' as const, standing: 'queued' as const, sentAt: null, dueAt: null, overdue: false }))
      const did: ActivityItem = { id: 'held-approved', at: c.firstLettersApprovedAt, actor: 'user', kind: 'approved', ref: null, summary: 'You approved the first letters.' }
      return { generatedAt, totals: totalsOf(queued, 0), requests: queued, tasks: [], activity: [did], agent }
    }
    const tasks = [...f.tasks.map((t) => ({ ...t, status: p.taskStatus[t.id] ?? t.status })), ...mockPeopleSearchTasks(c.firstLettersApprovedAt, c)]
    const open = tasks.filter((t) => t.status === 'open')
    const rows = rowsOf(p, f)
    const answers: ActivityItem[] = Object.entries(p.answers).map(([id, answer], i) => ({ id: `ans${i}`, at: generatedAt - i * 1000, actor: 'user', kind: 'answered', ref: tasks.find((t) => t.id === id)?.ref ?? null, summary: `You answered: ${answer}` }))
    return { generatedAt, totals: totalsOf(rows, open.length), requests: rows, tasks: open, activity: [...answers, ...f.events].slice(0, 80), agent }
  },
  async request(ref) {
    await load()
    await wait(250)
    return requestOf(ref)
  },
  async resolveTask(id, answer) {
    await load()
    await wait()
    const { p } = current()
    const ps = mockResolvePeopleSearchTask(id, answer)
    if (ps) return ps
    const t = fixture(p.customer).tasks.find((x) => x.id === id)
    if (!t) throw new ApiError(404, 'No such task', 'not_found')
    if (answer && t.options.length && !t.options.includes(answer)) throw new ApiError(400, 'That is not one of the choices on this card.', 'invalid_input')
    // An answer that makes Sepia write to the broker is refused while Sepia may not act, as the API does.
    if (answer && SENDS.has(answer)) {
      const c = p.customer
      if (c.authorizationRevokedAt) throw new ApiError(409, 'The authorization was withdrawn, so nothing is sent in your name. Sign a new one in Settings, then answer again.', 'authorization_required')
      if (c.status === 'paused') throw new ApiError(409, 'The agent is paused, so nothing is sent. Resume it in Settings, then answer again.', 'paused')
    }
    p.taskStatus[id] = 'done'
    if (answer) p.answers[id] = answer
    p.workingUntil = Date.now() + 6000
    await save()
    return { ...t, status: 'done' }
  },
  async requestAnswer(ref, answer) {
    await load()
    await wait()
    const { p } = current()
    if (!(answer in (requestOf(ref).answers ?? {}))) throw new ApiError(400, 'That cannot be recorded for this request now.', 'invalid_input')
    p.recorded = { ...p.recorded, [ref]: [...(p.recorded?.[ref] ?? []), { answer, at: Date.now() }] }
    // The cards that asked about it are answered by this too.
    for (const t of fixture(p.customer).tasks) if (t.ref === ref && (answer !== FILED || t.kind === 'complaint')) p.taskStatus[t.id] = answer === FILED ? 'done' : 'dismissed'
    await save()
    return requestOf(ref)
  },
  async task(id, profile) {
    await load()
    await wait(150)
    const { p } = current(profile)
    const c = p.customer
    const all = [...(c.firstLettersApprovedAt ? fixture(c).tasks : []), ...mockPeopleSearchTasks(c.firstLettersApprovedAt, c)]
    const t = all.find((x) => x.id === id)
    if (!t) throw new ApiError(404, 'No such task', 'not_found')
    return { ...t, status: p.taskStatus[id] ?? t.status }
  },
  async messages() {
    await load()
    await wait(250)
    return (await mailboxOf()).map(({ text: _text, links: _links, ...row }) => row)
  },
  async message(id) {
    await load()
    await wait(150)
    const m = (await mailboxOf()).find((x) => x.id === id)
    if (!m) throw new ApiError(404, 'No such message', 'not_found')
    return m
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
    const { p } = current()
    p.customer.status = 'active'
    p.lastRunAt = Date.now()
    p.workingUntil = Date.now() + 8000
    await save()
  },
  async runAgent() {
    await load()
    await wait()
    const { p } = current()
    p.lastRunAt = Date.now()
    p.workingUntil = Date.now() + 8000
    await save()
  },
  async pushToken() {
    await wait(200)
  },
  async removePushToken() {
    await wait(100)
  },
  async setNotifications({ email, pace, discreet, push }) {
    await load()
    await wait(200)
    // As the API: choosing how often is also choosing to get them.
    const on = email ?? (pace !== undefined ? true : undefined)
    if (on !== undefined) state.emailOff = !on
    state.choices = { ...state.choices, ...(pace ? { pace } : {}), ...(discreet !== undefined ? { discreet } : {}), ...(push ? { push: { needsYou: true, results: false, ...state.choices?.push, ...push } } : {}) }
    await save()
    return meOf()
  },
  async progress() {
    await load()
    await wait(250)
    return mockProgress(await workOf())
  },
  async progressSeen() {
    await load()
    state.progressSeen = { ...state.progressSeen, [current().id]: Date.now() }
    await save()
  },
  // What's new, what would help, reports and your information: the made-up accounts of scenes/.
  ...sceneReads,
  async update(id) {
    await load()
    await wait(150)
    const u = mockUpdate({ ...(await workOf()), own: true }, id)
    if (!u) throw new ApiError(404, 'No such message', 'not_found')
    return u
  },
  async report(kind) {
    await load()
    await wait(250)
    const w = await workOf()
    if (w.approvedAt === null || w.now - w.approvedAt < (kind === 'year' ? 330 : 90) * DAY) throw new ApiError(409, kind === 'year' ? 'This report opens about eleven months after your first letter.' : 'This report opens 90 days after your first letter.', 'too_early')
    return mockReport(w, kind)
  },
  async sessions() {
    await load()
    await wait(200)
    if (!needsSignIn) return []
    const here = Platform.OS === 'ios' ? 'Sepia app on iPhone' : Platform.OS === 'android' ? 'Sepia app on Android' : 'This browser'
    const others = state.otherSessionsEnded ? [] : [{ id: 's2', current: false, createdAt: Date.now() - 9 * DAY, device: 'Safari on iPhone', ipHint: '203.0.113.x' }]
    return [{ id: 's1', current: true, createdAt: Date.now() - 2 * HOUR, device: here, ipHint: '198.51.100.x' }, ...others]
  },
  async signOutEverywhere() {
    await load()
    await wait(400)
    const ended = state.otherSessionsEnded ? 0 : 1
    state.otherSessionsEnded = true
    await save()
    return { ok: true, ended }
  },

  // ── households ──
  async household() {
    await load()
    await wait(200)
    requireUser()
    if (!needsSignIn) return null
    return householdView()
  },
  async createHousehold(input) {
    await load()
    await wait()
    requireUser()
    if (!needsSignIn) throw new ApiError(404, 'Not available in self mode', 'not_available_in_self_mode')
    if (state.household) throw new ApiError(409, 'Already in a household', 'already_in_household')
    ensureOwnProfile(state.signedInEmail)
    state.household = { id: newId('hh'), name: input.name.trim(), plan: 'sepia', seats: config.mockBilling === 'beta' ? MAX_PEOPLE : Math.max(1, mockBillingState().people), members: [{ profileId: MOCK_ME, name: null, role: 'owner', kind: 'adult', status: 'active', inviteEmail: null }] }
    await save()
    return householdView()!
  },
  async invite(input) {
    await load()
    await wait()
    const h = requireAdmin()
    requireSeat(h)
    const email = input.email.trim().toLowerCase()
    if (email === state.signedInEmail) throw new ApiError(400, "That's your own email.")
    if (h.members.some((m) => m.inviteEmail === email)) throw new ApiError(409, 'Already invited', 'already_invited')
    const profileId = newId('inv')
    h.members.push({ profileId, name: null, role: input.role ?? 'member', kind: 'adult', status: 'invited', inviteEmail: email })
    // Pretend they open the email and join a little later; afterwards you see their totals only.
    setTimeout(() => {
      const m = state.household?.members.find((x) => x.profileId === profileId)
      if (m && m.status === 'invited') {
        Object.assign(m, { status: 'active', name: nameFromEmail(email), onboardingStep: 'emails', totals: { contacted: 0, removed: 0, waiting: 0, needsYou: 0 } })
        void save()
      }
    }, 45_000)
    await save()
    return householdView()!
  },
  async revokeInvite(profileId) {
    await load()
    await wait()
    const h = requireAdmin()
    const m = h.members.find((x) => x.profileId === profileId)
    if (!m || m.status !== 'invited') throw new ApiError(404, 'No such invite', 'not_found')
    h.members = h.members.filter((x) => x.profileId !== profileId)
    await save()
    return householdView()!
  },
  async acceptInvite(token) {
    await load()
    await wait(600)
    requireUser()
    if (!needsSignIn) throw new ApiError(404, 'Not available in self mode', 'not_available_in_self_mode')
    if (!AcceptInviteInput.safeParse({ token }).success || token !== MOCK_INVITE_TOKEN) throw new ApiError(404, 'Invalid invite', 'invalid_invite')
    if (state.household) throw new ApiError(409, 'Already in a household', 'already_in_household')
    ensureOwnProfile(state.signedInEmail)
    state.household = {
      id: newId('hh'),
      name: 'The Okafor household',
      plan: 'sepia',
      seats: 4,
      members: [
        { profileId: 'prf_0ca10000000000000000000000000001', name: 'Dana Okafor', role: 'owner', kind: 'adult', status: 'active', inviteEmail: null, totals: { contacted: 340, removed: 251, waiting: 83, needsYou: 0 }, onboardingStep: 'done' },
        { profileId: MOCK_ME, name: null, role: 'member', kind: 'adult', status: 'active', inviteEmail: null },
        { profileId: 'prf_0ca10000000000000000000000000002', name: 'Tobi Okafor', role: 'member', kind: 'dependent', status: 'active', inviteEmail: null, relationship: 'child' },
      ],
    }
    await save()
    return householdView()!
  },
  async addDependent(input) {
    await load()
    await wait()
    const h = requireAdmin()
    requireSeat(h)
    const profileId = newId('prf')
    h.members.push({ profileId, name: input.legalName.trim(), role: 'member', kind: 'dependent', status: 'active', inviteEmail: null, relationship: input.relationship })
    state.profiles[profileId] = profileState(freshCustomer({ legalName: input.legalName.trim() }))
    await save()
    return householdView()!
  },
  async removeMember(profileId) {
    await load()
    await wait()
    const h = requireHousehold()
    if (profileId !== MOCK_ME && !canAdmin(myMember())) throw new ApiError(403, 'Owner or admin only', 'forbidden')
    const m = h.members.find((x) => x.profileId === profileId)
    if (!m) throw new ApiError(404, 'No such member', 'not_found')
    if (m.role === 'owner' && profileId !== MOCK_ME) throw new ApiError(403, "The owner can't be removed.", 'forbidden')
    if (profileId === MOCK_ME) {
      leave(h)
      await save()
      return null
    }
    // A removed dependent is kept (paused) until it is restored or deleted, as on the server.
    if (m.kind === 'dependent') {
      m.removedAt = Date.now()
      const own = state.profiles[profileId]
      if (own) own.customer.status = 'paused'
    } else h.members = h.members.filter((x) => x.profileId !== profileId)
    await save()
    return householdView()
  },
  async restoreDependent(profileId) {
    await load()
    await wait()
    const h = requireAdmin()
    const m = h.members.find((x) => x.profileId === profileId && x.removedAt)
    if (!m) throw new ApiError(409, 'Not removed', 'not_removed')
    requireSeat(h)
    delete m.removedAt
    await save()
    return householdView()!
  },
  async shareView(profileId, _email) {
    await load()
    await wait(600)
    const h = requireAdmin()
    const m = h.members.find((x) => x.profileId === profileId && !x.removedAt)
    if (!m) throw new ApiError(404, 'No such member', 'not_found')
    if (m.kind !== 'dependent' || m.relationship !== 'managed_adult') throw new ApiError(409, 'Not a managed adult', 'not_a_managed_adult')
    state.viewLink = { profileId, createdAt: Date.now(), stoppedAt: null }
    await save()
    return { ok: true }
  },
  async sharedView(token) {
    await load()
    await wait(300)
    return mockSharedView(token)
  },
  async sharedStop(token) {
    await load()
    await wait(500)
    const v = mockSharedView(token)
    if (state.viewLink && !state.viewLink.stoppedAt) {
      const at = Date.now()
      state.viewLink.stoppedAt = at
      const own = state.profiles[state.viewLink.profileId]
      if (own) Object.assign(own.customer, { status: 'paused', authorizedAt: null, authorizationRevokedAt: at, stoppedByPersonAt: at })
      await save()
    }
    return { ...v, status: 'paused', stoppedAt: state.viewLink?.stoppedAt ?? Date.now() }
  },
  async sharedStart(token) {
    await load()
    await wait(500)
    const v = mockSharedView(token)
    if (state.viewLink?.stoppedAt) {
      state.viewLink.stoppedAt = null
      const own = state.profiles[state.viewLink.profileId]
      if (own) own.customer.stoppedByPersonAt = null
      await save()
    }
    return { ...v, stoppedAt: null }
  },
  async leaveHousehold() {
    await load()
    await wait()
    leave(requireHousehold())
    await save()
    return null
  },

  // ── your data ──

  async complaintDocument() {
    return mockApi.complaintPacket('')
  },
  async complaintFiled(packetId) {
    await load()
    await wait()
    // Filed from a request's page: the same as answering the card, which goes with it.
    const { p } = current()
    for (const t of fixture(p.customer).tasks.filter((t) => t.kind === 'complaint')) {
      p.taskStatus[t.id] = 'done'
      p.answers[t.id] = 'I filed it'
    }
    await save()
    const now = Date.now()
    return { id: packetId, regulator: REGULATOR.name, filingUrl: REGULATOR.url, status: 'filed', brokers: [], createdAt: now, updatedAt: now, filedAt: now }
  },

  /** Mock packet: the demo has no stored letters to assemble, so it says what the real file holds. */
  async complaintPacket() {
    const filename = `sepia-complaint-packet-${new Date().toISOString().slice(0, 10)}.txt`
    const text = 'Demo data (EXPO_PUBLIC_API_MOCK). The real packet lists each company that did not comply, with every letter, delivery record and reply in order, and the regulator\'s filing page.\n'
    return { filename, via: await deliverText(text, filename, 'text/plain') }
  },

  /**
   * Mock export. The real API streams a ZIP (README.txt, profile, letters and replies as .eml, screenshots, …); the
   * mock has no ZIP writer, so it hands over the same facts as a single JSON file named `.json`, never `.zip`.
   */
  async exportData() {
    await load()
    const { id, p } = current()
    const now = Date.now()
    const recent = (state.exports?.[id] ?? []).filter((t) => t > now - HOUR)
    if (recent.length >= EXPORTS_PER_HOUR) throw new ApiError(429, 'Too many exports', 'export_rate_limited')
    state.exports = { ...state.exports, [id]: [...recent, now] }
    await save()
    const [me, dash] = [meOf(), await mockApi.dashboard()]
    const archive = {
      note: 'Demo data (EXPO_PUBLIC_API_MOCK). The real export is a ZIP with a README, your profile, every letter and reply as .eml, form-run screenshots, tasks and activity.',
      exportedAt: new Date(now).toISOString(),
      profile: me.customer,
      requests: dash.requests,
      tasks: dash.tasks,
      activity: dash.activity,
      household: householdView(),
      ...(id === MOCK_ME && needsSignIn ? { marketing: { productUpdates: mockMarketingView().optedIn ? 'on' : 'off', consentHistory: state.marketing ?? [] } } : {}),
    }
    await wait(600)
    const slug = (p.customer.legalName ?? 'profile').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'profile'
    const filename = `sepia-export-${slug}-${new Date(now).toISOString().slice(0, 10)}.json`
    const via = await deliverText(JSON.stringify(archive, null, 2), filename, 'application/json')
    return { filename, via }
  },

  async deleteAccount(input) {
    await load()
    await wait(900)
    requireUser()
    if (input.confirm !== 'DELETE') throw new ApiError(400, 'Type DELETE to confirm', 'invalid_input')
    const plan = mockBillingStatus()
    if (config.mockBilling === 'live' && plan.plan !== 'free' && plan.willRenew && !input.subscriptionAcknowledged) {
      throw new ApiError(409, 'Your plan is set to renew. Deleting your account does not cancel it: cancel it where you bought it first, or confirm you want to delete anyway.', 'subscription_active', { error: 'subscription_active', managementUrl: plan.managementUrl, source: plan.source, expiresAt: plan.expiresAt })
    }
    let profiles = 1
    const h = needsSignIn ? state.household : null
    const me = myMember()
    if (h && me) {
      const others = h.members.filter((m) => m.profileId !== MOCK_ME)
      if (me.role === 'owner') {
        if (others.some((m) => m.kind !== 'dependent')) {
          throw new ApiError(409, 'You own a household with other adults in it. Remove them (and revoke pending invites) first, then delete your account.', 'owner_must_transfer_or_remove')
        }
        if (others.length && !input.deleteDependents) {
          throw new ApiError(409, `Your household has ${others.length} ${others.length === 1 ? 'person' : 'people'} you manage. Deleting your account deletes their data too.`, 'dependents_need_confirmation', { error: 'dependents_need_confirmation', dependents: others.length })
        }
        for (const m of others) delete state.profiles[m.profileId]
        profiles += others.length
        state.household = null
      } else {
        h.members = h.members.filter((m) => m.profileId !== MOCK_ME)
      }
    }
    delete state.profiles[MOCK_ME]
    state.exports = {}
    state.marketing = []
    state.signedInEmail = null
    fixtureCache.clear()
    await save()
    return { deleted: true, profiles, at: Date.now(), backupRetentionDays: 30 }
  },

  async purgeDependent(profileId) {
    await load()
    await wait(700)
    const h = requireAdmin()
    const m = h.members.find((x) => x.profileId === profileId)
    if (!m || m.kind !== 'dependent') throw new ApiError(404, 'No such dependent', 'not_found')
    h.members = h.members.filter((x) => x.profileId !== profileId)
    delete state.profiles[profileId]
    if (state.exports) delete state.exports[profileId]
    await save()
    return householdView()
  },

  // ── people-search ──

  async peopleSearch() {
    await load()
    await wait()
    const c = current().p.customer
    return mockPeopleSearchReport(c.legalName, c.city, c.region)
  },
  async startScan() {
    await load()
    await wait(800)
    mockRescan()
    const c = current().p.customer
    return mockPeopleSearchReport(c.legalName, c.city, c.region)
  },
  async confirmListing(id, isMe) {
    await load()
    await wait()
    mockAnswerListing(id, isMe)
    const c = current().p.customer
    return mockPeopleSearchReport(c.legalName, c.city, c.region)
  },
  async pasteListing(taskId, url) {
    await load()
    await wait()
    const r = config.mockCase ? mockPaste(taskId, url) : null
    if (!r) throw new ApiError(404, 'This card is closed.', 'not_found')
    if (r === 'not_a_listing') throw new ApiError(400, 'That is not the address of a listing on BeenVerified. It starts with https:// and has beenverified.com in it. Open your listing and copy the address from the top of your browser.', 'not_a_listing')
    return mockCaseTasks('', ', ').find((t) => t.id === taskId)!
  },
  async searchHints() {
    await load()
    await wait()
    return mockHints()
  },
  async saveSearchHints(input) {
    await load()
    await wait()
    mockSaveHints(input)
    return { ruledOut: 0 }
  },
  async billing() {
    await load()
    await wait(120)
    return mockBillingStatus()
  },
  async syncBilling() {
    await load()
    await wait(300)
    return mockBillingStatus()
  },

  async redeemCode(code) {
    await load()
    await wait(500)
    const word = code.toUpperCase().replace(/[^A-Z0-9]/g, '')
    if (!word || word.startsWith('NO')) throw new ApiError(400, 'That code does not work. Check the spelling, or ask whoever gave it to you.', 'invalid_code')
    await mockBillingPurchase(Number(word.match(/10|[2-9]/)?.[0] ?? 1), true)
    return mockBillingStatus()
  },

  // ── product updates (the signed-in account's own choice; same rules as the API) ──

  async marketingConsent() {
    await load()
    await wait(120)
    return mockMarketingView()
  },
  async setMarketingConsent(input) {
    await load()
    await wait(250)
    if (!needsSignIn) throw new ApiError(404, 'Not available when you run Sepia yourself', 'not_found')
    const history = (state.marketing ??= [])
    const last = history[history.length - 1]
    // The sign-up box is recorded once, as the first record; it never overrides a later choice.
    if (input.source === 'signup' && last) return mockMarketingView()
    if (!last || last.optedIn !== input.optedIn) history.push({ optedIn: input.optedIn, source: input.source, at: Date.now(), wordingVersion: input.optedIn ? (input.wordingVersion ?? MARKETING_CONSENT_WORDING.version) : null })
    await save()
    return mockMarketingView()
  },
}

/** With `?scene=busy` (mock-scenes.ts) the account is one of the made-up ones the API was asked about. */
export const mockApi: Api = inScene(fixtures)

function mockMarketingView(): MarketingConsent {
  if (!needsSignIn) return { available: false, optedIn: false, source: null, at: null, wordingVersion: null, suppressed: false }
  const last = state.marketing?.[state.marketing.length - 1]
  return { available: true, optedIn: last?.optedIn ?? false, source: last?.source ?? null, at: last?.at ?? null, wordingVersion: last?.wordingVersion ?? null, suppressed: false }
}

/** The owner can leave only once everyone else (and every pending invite) is gone; there is no ownership transfer. */
function leave(h: MockHousehold) {
  const me = myMember()
  if (me?.role === 'owner' && h.members.some((m) => m.profileId !== MOCK_ME && !m.removedAt)) throw new ApiError(409, 'Owner cannot leave', 'owner_cannot_leave')
  if (me?.role === 'owner' && h.members.some((m) => m.removedAt)) throw new ApiError(409, 'Removed dependents remain', 'removed_dependents_remain')
  state.household = null
}

/** The active profile's mailbox, built from the same fixture the request pages use. Demo mail only. */
/** What the progress page is counted from. */
async function workOf(): Promise<MockWork> {
  const { id, p } = current()
  const c = p.customer
  const rows = (await mockApi.dashboard()).requests
  const quote: Partial<Record<RequestState, string>> = { deleted: 'We have deleted the personal information associated with this request.', no_record: 'We were unable to locate any record matching the details you provided.', opted_out: 'You have been opted out of the sale of your information.' }
  const replyIds = new Map(rows.filter((r) => r.sentAt).flatMap((r) => requestOf(r.ref).messages.filter((m) => m.direction === 'in').map((m) => [r.ref, { id: m.id, at: m.at, quote: quote[r.state] ?? null }] as const)))
  return { now: Date.now(), approvedAt: config.mockHeld ? null : c.firstLettersApprovedAt, rows, search: mockPeopleSearchReport(c.legalName, c.city, c.region), seenAt: state.progressSeen?.[id] ?? null, own: id === MOCK_ME, replyIds }
}

async function mailboxOf(): Promise<MessageDetail[]> {
  const { p } = current()
  const c = p.customer
  if (!c.firstLettersApprovedAt) return []
  const f = fixture(c)
  const out: MessageDetail[] = []
  for (const row of rowsOf(p, f).filter((r) => r.sentAt).slice(0, 25)) {
    const d = requestOf(row.ref)
    for (const m of d.messages) {
      const text = m.text
      const row2: MessageRow = { id: m.id, ref: row.ref, broker: row.broker, direction: m.direction, at: m.at, from: m.from, to: m.to, subject: m.subject, preview: text.replace(/\s+/g, ' ').slice(0, 160), verified: m.direction === 'in' ? true : null, classifiedAs: m.classifiedAs }
      out.push({ ...row2, text, links: text.match(/https:\/\/[^\s<>"')\]]+/g) ?? [] })
    }
  }
  // Mail that matched no request: it failed the sender check, so its links are not trusted.
  const junk = 'Congratulations! Confirm your details to claim your reward: https://rewards.example.net/claim'
  out.push({ id: 'mock-unverified', ref: null, broker: null, direction: 'in', at: Date.now() - 3 * DAY, from: 'offers@rewards.example.net', to: c.mailbox ?? '', subject: 'You have been selected', preview: junk.slice(0, 160), verified: false, classifiedAs: null, text: junk, links: ['https://rewards.example.net/claim'] })
  return out.sort((a, b) => b.at - a.at)
}

/** What a managed adult sees through their private link. In the demo any token of the right length opens it. */
function mockSharedView(token: string): SharedView {
  if (!token || token.length < 32) throw new ApiError(404, 'Invalid link', 'invalid_link')
  const link = state.viewLink ?? { profileId: 'prf_5e1f0000000000000000000000000004', createdAt: Date.now() - DAY, stoppedAt: null }
  const own = state.profiles[link.profileId]?.customer
  const member = state.household?.members.find((m) => m.profileId === link.profileId)
  const manager = state.profiles[MOCK_ME]?.customer.legalName ?? 'Jordan Rivera'
  const name = own?.legalName ?? member?.name ?? 'Rosa Rivera'
  const facts = [...FAMOUS_BROKERS, ...MORE_BROKERS].filter((b) => b.email).slice(0, 9)
  const sentAt = Date.now() - 9 * DAY
  const requests = facts.map((b, i) => ({ broker: b.display, label: i === 0 ? 'Deleted' : i === 1 ? 'No data held' : 'Request sent', sentAt }))
  return {
    name,
    managedBy: manager,
    status: link.stoppedAt ? 'paused' : 'active',
    authorization: { signedAt: sentAt - HOUR, signedBy: manager, text: mockAuthorizationText(name, 'us-ca', { name: manager, relationship: 'managed_adult' }) },
    totals: { contacted: requests.length, confirmedDeleted: 1, noRecord: 1, optedOut: 0, waiting: requests.length - 2 },
    requests,
    stoppedAt: link.stoppedAt,
    expiresAt: link.createdAt + VIEW_LINK_DAYS * DAY,
  }
}
