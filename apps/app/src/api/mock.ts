// In-memory Sepia API with realistic fixtures (real broker names and registry stats from packages/broker-data,
// letters rendered by @sepia/core). Lets the whole app run with EXPO_PUBLIC_API_MOCK=1 and no backend.
//
// It follows the contract's tenancy rules so the UI is exercised against the real semantics:
// - every customer route acts on the caller's own profile, or the one in X-Sepia-Profile (read from the same
//   active-profile store the HTTP client sends from), and refuses (403) anything that is not yours or a dependent you
//   manage as owner/admin;
// - other adults in the household are visible only as progress totals.

import { Platform } from 'react-native'
import { letter, newRequest, type Broker, type JurisdictionId, type Profile, type RequestState } from '@sepia/core'
import { AcceptInviteInput, EXPORTS_PER_HOUR, MARKETING_CONSENT_WORDING, type MarketingConsent, type ActivityItem, type BillingPeriod, type BillingStatus, type Dashboard, type Group, type Household, type HouseholdMember, type HouseholdRole, type LetterPreview, type Me, type RequestDetail, type RequestRow, type Task, type Totals } from '@sepia/contracts'
import { FAMOUS_BROKERS, MORE_BROKERS, REGISTRY, type BrokerFact } from '../data/brokerFacts'
import { config, needsAuthorization, needsSignIn } from '../lib/config'
import { deliverText } from '../lib/files'
import { kv } from '../lib/storage'
import { getActiveProfile } from './profile'
import { mockAnswerListing, mockHints, mockPeopleSearchReport, mockPeopleSearchTasks, mockRescan, mockResolvePeopleSearchTask, mockSaveHints } from './mock-people-search'
import { ApiError, type Api, type Customer } from './types'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const KEY = 'sepia.mock.v2'
export const MOCK_SCREENSHOT = 'mock-asset://form-confirmation'
/** The signed-in user's own profile id. */
export const MOCK_ME = 'prf_5e1f0000000000000000000000000001'
/** Open /invite?token=<this> to try accepting an invite in mock mode. */
export const MOCK_INVITE_TOKEN = 'demo-invite-7Kq2xP9mW4rT'

interface ProfileState {
  customer: Customer
  taskStatus: Record<string, Task['status']>
  answers: Record<string, string>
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
  billing?: { plan: 'free' | 'sepia' | 'family'; period: BillingPeriod | null; since: number }
  /** Product updates: the account's consent records, newest last (append-only, like the API). */
  marketing?: { optedIn: boolean; source: 'signup' | 'settings'; at: number; wordingVersion: string | null }[]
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
        name: 'The Rivera family',
        plan: 'family',
        seats: 4,
        members: [
          { profileId: MOCK_ME, name: null, role: 'owner', kind: 'adult', status: 'active', inviteEmail: null },
          { profileId: 'prf_5e1f0000000000000000000000000002', name: 'Sam Rivera', role: 'admin', kind: 'adult', status: 'active', inviteEmail: null, totals: { contacted: 212, removed: 131, waiting: 74, needsYou: 2 }, onboardingStep: 'done' },
          { profileId: 'prf_5e1f0000000000000000000000000003', name: null, role: 'member', kind: 'dependent', status: 'active', inviteEmail: null, relationship: 'child' },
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

function ensureOwnProfile(email: string | null): ProfileState {
  const own = (state.profiles[MOCK_ME] ??= profileState(freshCustomer()))
  // Registration confirms the sign-in email: it is the first known email, already verified.
  if (email && !own.customer.knownEmails.some((e) => e.address === email)) own.customer.knownEmails.unshift({ address: email, verifiedAt: Date.now(), letters: false })
  return own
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

const LABEL: Record<RequestState, [string, Group]> = {
  draft: ['Written, not sent', 'queued'],
  sent: ['Letter sent', 'waiting'],
  acknowledged: ['Acknowledged', 'waiting'],
  answered: ['We answered their excuse', 'waiting'],
  form_needed: ['Filling their form', 'waiting'],
  verify_needed: ['Confirming the request', 'waiting'],
  complaint_ready: ['In your complaint packet', 'stuck'],
  complaint_filed: ['Complaint filed', 'closed'],
  stuck: ['We could not finish this one', 'stuck'],
  deleted: ['Broker says deleted', 'removed'],
  no_record: ['No record found', 'closed'],
  no_answer: ['No answer (no law requires one)', 'closed'],
  refused: ['Refused (no law requires it)', 'closed'],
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
        no_record: 'says it found no record of you',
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
    replyTo: c.mailbox ?? 'you@sepia-mail.com',
    knownEmails: c.knownEmails.filter((e) => e.verifiedAt && e.letters !== false).map((e) => e.address),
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


// ───────────────────────────── tenancy ─────────────────────────────

function requireUser() {
  if (needsSignIn && !state.signedInEmail) throw new ApiError(401, 'Not signed in', 'unauthorized')
}

function myMember(): MockMember | null {
  return state.household?.members.find((m) => m.profileId === MOCK_ME) ?? null
}

const canAdmin = (m: MockMember | null) => !!m && (m.role === 'owner' || m.role === 'admin')

/** The profile this request acts on: yours, or the X-Sepia-Profile one if you may act on it. */
function current(): { id: string; p: ProfileState } {
  requireUser()
  const header = getActiveProfile()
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
  }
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
  const open = f.tasks.filter((t) => (p.taskStatus[t.id] ?? t.status) === 'open').length
  const t = totalsOf(f.rows, open)
  return { contacted: t.contacted, removed: t.removed, waiting: t.waiting, needsYou: t.needsYou }
}

/** The household as the caller may see it: totals only for other adults, invite emails only for owner/admin. */
function householdView(): Household | null {
  const h = state.household
  if (!h) return null
  const me = myMember()
  const admin = canAdmin(me)
  const members: HouseholdMember[] = h.members.map((m) => {
    const isMe = m.profileId === MOCK_ME
    const own = state.profiles[m.profileId]
    const dependent = m.kind === 'dependent'
    const canManage = isMe || (dependent && admin)
    const name = isMe || dependent ? (own?.customer.legalName ?? m.name) : m.name
    return {
      profileId: m.profileId,
      name: m.status === 'invited' ? null : name,
      role: m.role,
      kind: m.kind,
      status: m.status,
      inviteEmail: m.status === 'invited' && admin ? m.inviteEmail : null,
      isMe,
      canManage,
      onboardingStep: m.status === 'invited' ? null : isMe || dependent ? (own?.customer.onboardingStep ?? 'profile') : (m.onboardingStep ?? null),
      totals: m.status === 'invited' ? null : canManage ? totalsFor(m.profileId) : admin ? (m.totals ?? null) : null,
    }
  })
  return { id: h.id, name: h.name, plan: h.plan, seats: h.seats, members }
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
  if (h.members.length >= h.seats) throw new ApiError(409, 'Seats full', 'seats_full')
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
  return state.billing ?? (config.mockStart === 'dashboard' ? { plan: 'family', period: 'yearly', since: Date.now() - 38 * DAY } : { plan: 'free', period: null, since: 0 })
}

/** The fake store's purchase: the plan starts now (an upgrade or downgrade replaces the old one at once). */
export async function mockBillingPurchase(plan: 'sepia' | 'family', period: BillingPeriod) {
  await load()
  state.billing = { plan, period, since: Date.now() }
  if (state.household && myMember()?.role === 'owner') Object.assign(state.household, plan === 'family' ? { plan: 'family', seats: 4 } : { plan, seats: 1 })
  await save()
}

function mockBillingStatus(): BillingStatus {
  const b = mockBillingState()
  const paid = b.plan !== 'free'
  const live = config.mockBilling === 'live'
  const source = Platform.OS === 'web' ? 'web' : Platform.OS === 'ios' ? 'app_store' : 'play_store'
  return {
    mode: config.mockBilling,
    plan: paid ? b.plan : 'free',
    period: paid ? b.period : null,
    status: paid ? 'active' : 'none',
    source: paid ? source : null,
    productId: paid ? `${b.plan}_${b.period}` : null,
    pending: null,
    expiresAt: paid ? b.since + (b.period === 'monthly' ? 30 : 365) * DAY : null,
    graceExpiresAt: null,
    willRenew: paid,
    managementUrl: paid && source === 'web' ? 'https://billing.revenuecat.com/manage/demo' : null,
    sandbox: true,
    removal: !live || paid,
    coveredBy: !live ? 'beta' : paid ? 'own' : null,
  }
}

// ───────────────────────────── the API ─────────────────────────────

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
    const c = requireCustomer()
    const a = address.trim().toLowerCase()
    if (!c.knownEmails.some((e) => e.address === a)) {
      c.knownEmails.push({ address: a, verifiedAt: null, letters: true })
      // Pretend the person clicks the confirmation link a few seconds later.
      setTimeout(() => {
        const e = c.knownEmails.find((x) => x.address === a)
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
    const { id, p } = current()
    const c = p.customer
    // A dependent's authorization is signed by the guardian (the signed-in user), on their behalf.
    const signer = id === MOCK_ME ? c.legalName : state.profiles[MOCK_ME]?.customer.legalName
    const same = !!signer && input.signedName.trim().replace(/\s+/g, ' ').toLowerCase() === signer.trim().replace(/\s+/g, ' ').toLowerCase()
    if (!same && id !== MOCK_ME) throw new ApiError(409, "The signature must match the guardian's own saved legal name.", null)
    if (!same) throw new ApiError(400, 'Type your full legal name exactly as above.')
    c.authorizedAt = Date.now()
    c.onboardingStep = 'mailbox'
    await save()
    setTimeout(() => {
      if (!c.mailbox) {
        c.mailbox = mailboxFor(c.legalName)
        c.onboardingStep = 'approve'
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
  async approveFirstLetters() {
    await load()
    await wait(700)
    const { p } = current()
    const c = p.customer
    c.mailbox ??= mailboxFor(c.legalName)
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
      status: paused ? 'paused' : p.workingUntil > generatedAt ? 'working' : 'idle',
    }
    if (!c.firstLettersApprovedAt) {
      return { generatedAt, totals: totalsOf([], 0), requests: [], tasks: [], activity: [], agent }
    }
    const f = fixture(c)
    const tasks = [...f.tasks.map((t) => ({ ...t, status: p.taskStatus[t.id] ?? t.status })), ...mockPeopleSearchTasks(c.firstLettersApprovedAt)]
    const open = tasks.filter((t) => t.status === 'open')
    const doneRefs = new Set(tasks.filter((t) => t.status !== 'open' && t.ref).map((t) => t.ref))
    const rows = f.rows.map((row) => (doneRefs.has(row.ref) ? { ...row, group: 'waiting' as const, label: 'Agent is on it' } : row))
    const answers: ActivityItem[] = Object.entries(p.answers).map(([id, answer], i) => ({ id: `ans${i}`, at: generatedAt - i * 1000, actor: 'user', kind: 'answered', ref: tasks.find((t) => t.id === id)?.ref ?? null, summary: `You answered: ${answer}` }))
    return { generatedAt, totals: totalsOf(rows, open.length), requests: rows, tasks: open, activity: [...answers, ...f.events].slice(0, 80), agent }
  },
  async request(ref) {
    await load()
    await wait(250)
    const c = requireCustomer()
    const f = fixture(c)
    const row = f.rows.find((x) => x.ref === ref)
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
    const { p } = current()
    const ps = mockResolvePeopleSearchTask(id, answer)
    if (ps) return ps
    const t = fixture(p.customer).tasks.find((x) => x.id === id)
    if (!t) throw new ApiError(404, 'No such task', 'not_found')
    p.taskStatus[id] = 'done'
    if (answer) p.answers[id] = answer
    p.workingUntil = Date.now() + 6000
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
    state.household = { id: newId('hh'), name: input.name.trim(), plan: 'family', seats: 4, members: [{ profileId: MOCK_ME, name: null, role: 'owner', kind: 'adult', status: 'active', inviteEmail: null }] }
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
      plan: 'family',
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
    h.members = h.members.filter((x) => x.profileId !== profileId)
    if (m.kind === 'dependent') delete state.profiles[profileId]
    await save()
    return householdView()
  },
  async leaveHousehold() {
    await load()
    await wait()
    leave(requireHousehold())
    await save()
    return null
  },

  // ── your data ──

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
  async searchHints() {
    await load()
    await wait()
    return mockHints()
  },
  async saveSearchHints(input) {
    await load()
    await wait()
    mockSaveHints(input)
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

function mockMarketingView(): MarketingConsent {
  if (!needsSignIn) return { available: false, optedIn: false, source: null, at: null, wordingVersion: null, suppressed: false }
  const last = state.marketing?.[state.marketing.length - 1]
  return { available: true, optedIn: last?.optedIn ?? false, source: last?.source ?? null, at: last?.at ?? null, wordingVersion: last?.wordingVersion ?? null, suppressed: false }
}

/** The owner can leave only once everyone else (and every pending invite) is gone; there is no ownership transfer. */
function leave(h: MockHousehold) {
  const me = myMember()
  if (me?.role === 'owner' && h.members.some((m) => m.profileId !== MOCK_ME)) throw new ApiError(409, 'Owner cannot leave', 'owner_cannot_leave')
  state.household = null
}
