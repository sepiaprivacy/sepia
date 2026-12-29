// Turning stored rows into the contract shapes: Me, Dashboard, RequestDetail.

import { brokers, type BrokerRecord } from '@sepia/broker-data'
import type { ActivityItem, Dashboard, Group, Me, Mode, OnboardingStep, RequestDetail, RequestRow, RequestStanding, Totals } from '@sepia/contracts'
import { law, type Request, type RequestState, type StuckReason } from '@sepia/core'
import type { Customer } from '@sepia/db'
import { requestAnswers } from './answers.ts'
import { cardContext, presentTask } from './cards.ts'
import { updatesOnFor } from './env.ts'
import { OUTBOUND_PAUSED_KEY } from './ops.ts'
import { REVIEW_BROKERS } from './review-fixtures.ts'
import { zoneOf } from './time-zone.ts'
import type { Deps } from './wiring.ts'

/** The registry by id. The made-up companies of the store reviewers' demo account are found by id too, and never listed or counted. */
class Registry extends Map<string, BrokerRecord> {
  private readonly made = new Map(REVIEW_BROKERS.map((b) => [b.id, b]))
  override get(id: string) {
    return super.get(id) ?? this.made?.get(id)
  }
}
export const BROKERS: ReadonlyMap<string, BrokerRecord> = new Registry(brokers.map((b) => [b.id, b]))

export const STATES: Record<RequestState, { group: Group; label: string; standing: RequestStanding }> = {
  draft: { group: 'queued', label: 'Queued', standing: 'queued' },
  sent: { group: 'waiting', label: 'Request sent', standing: 'waiting' },
  acknowledged: { group: 'waiting', label: 'Broker acknowledged', standing: 'waiting' },
  answered: { group: 'waiting', label: 'We answered the broker', standing: 'waiting' },
  // Sepia's own work, not the customer's: it fills the form or opens the link. Nothing here is theirs to do; only an
  // open card moves a request to "needs you".
  form_needed: { group: 'working', label: 'Filling their web form', standing: 'with_sepia' },
  verify_needed: { group: 'working', label: 'Confirming the request', standing: 'with_sepia' },
  stuck: { group: 'stuck', label: 'We could not finish this one', standing: 'unreachable' },
  complaint_ready: { group: 'stuck', label: 'In your complaint packet', standing: 'escalated' },
  bounced: { group: 'stuck', label: 'Could not reach the broker', standing: 'unreachable' },
  deleted: { group: 'removed', label: 'Broker says deleted', standing: 'deleted' },
  opted_out: { group: 'removed', label: 'Opted out', standing: 'opted_out' },
  // Closed without a removal. "No record found" is the broker's word that it found nothing with the details given:
  // it is not proof that it holds nothing, so it is never counted as removed, and it is shown and counted apart.
  no_record: { group: 'closed', label: 'No record found', standing: 'no_record' },
  no_answer: { group: 'closed', label: 'No answer (no law requires one)', standing: 'closed' },
  refused: { group: 'closed', label: 'Refused (no law requires it)', standing: 'closed' },
  complaint_filed: { group: 'closed', label: 'Complaint filed', standing: 'closed' },
  skipped: { group: 'off', label: 'Skipped', standing: 'off' },
  not_a_broker: { group: 'off', label: 'Not a data broker', standing: 'off' },
}

/** What a stuck request says on the dashboard: the plain reason. It is on the operator's list, not the customer's. */
export const STUCK_LABEL: Record<StuckReason, string> = {
  form_not_found: 'No web form found on their site yet',
  form_blocked: 'Their web form asks for something we do not give',
  form_wants_authorization: 'Their web form asks for a document we do not upload',
  form_needs_detail: 'Their web form requires a detail we do not give',
  form_failing: 'Their web form keeps failing',
  form_unconfirmed: 'Web form may have been sent, not confirmed by them',
  id_demanded: 'Their web form demands an ID document',
  verify_failed: 'Their confirmation link did not work',
  verify_link_offsite: 'Their confirmation link is not on their own site',
  no_address: 'No address for their web form',
}

/** Activity the person has no use for: the agent's own budget and guard-rail notes. Kept in the export. */
const INTERNAL_EVENTS = new Set(['agent_budget', 'agent_error', 'agent.rejected', 'agent_no_plan'])

export function brokerSite(b: BrokerRecord | undefined): string {
  if (!b) return ''
  if (b.website) {
    try {
      return new URL(b.website).hostname.replace(/^www\./, '')
    } catch {
      // fall through
    }
  }
  return b.domains[0] ?? ''
}

/** `asked`: refs an open card asks the person about. Those requests wait on them, whatever their state. */
export function toRow(r: Request, now: number, asked?: ReadonlySet<string>): RequestRow {
  const b = BROKERS.get(r.brokerId)
  const known = STATES[r.state] ?? { group: 'off' as const, label: r.state, standing: 'off' as const }
  const label = r.state === 'stuck' && r.stuckReason ? (STUCK_LABEL[r.stuckReason] ?? known.label) : known.label
  const waitsOnPerson = !!asked?.has(r.ref) && known.group !== 'removed' && known.group !== 'closed' && known.group !== 'off'
  const group = waitsOnPerson ? 'needs_you' : known.group
  return {
    ref: r.ref,
    brokerId: r.brokerId,
    broker: b?.name ?? r.brokerId,
    site: brokerSite(b),
    state: r.state,
    label: waitsOnPerson ? `Needs you: ${label.charAt(0).toLowerCase()}${label.slice(1)}` : label,
    group,
    channel: r.channel,
    sentAt: r.sentAt ?? null,
    dueAt: r.dueAt ?? null,
    overdue: group === 'waiting' && r.dueAt != null && r.dueAt < now,
    standing: waitsOnPerson ? 'needs_you' : known.standing,
  }
}

export function onboardingStep(c: Customer, mode: Mode): OnboardingStep {
  if (!c.legalName || !c.jurisdiction) return 'profile'
  // Setup was finished once. Withdrawing the authorization later stops the work; it does not send the person back
  // through setup (Me.customer.authorizationRevokedAt says so, and Settings offers to sign again).
  if (c.firstLettersApprovedAt && c.mailbox) return 'done'
  // No "emails" gate: which addresses go into letters is the person's choice, and none is a valid choice (a child
  // often has no email at all). Letters list the confirmed ones at the moment they are sent.
  if (mode !== 'self' && !c.authorization) return 'authorize'
  if (!c.mailbox) return 'mailbox'
  if (!c.firstLettersApprovedAt) return 'approve'
  return 'done'
}

/** `user` is the signed-in login; `customer` is the profile the request acts on (their own, or a dependent's). */
export async function buildMe(deps: Deps, userId: string, profileId: string = userId): Promise<Me> {
  const [u, c, notices] = await Promise.all([deps.store.getUser(userId), deps.store.getCustomer(profileId), deps.store.getNoticeState(userId)])
  const login = profileId === userId ? c : await deps.store.getCustomer(userId)
  return {
    mode: deps.env.mode,
    ...(deps.env.auditOnly ? { auditOnly: true } : {}),
    user: u,
    notifications: {
      email: !notices.emailOff,
      updates: updatesOnFor(deps.env, u?.email ?? null),
      pace: notices.pace ?? 'right',
      discreet: !!notices.discreet,
      // Discreet mode turns alerts off unless one was turned on by hand.
      push: { needsYou: notices.pushNeedsYou ?? !notices.discreet, results: !!notices.pushResults },
      ...(login ? { timeZone: zoneOf(login) } : {}),
      trouble: notices.trouble ?? null,
    },
    customer: c && {
      legalName: c.legalName,
      jurisdiction: c.jurisdiction,
      city: c.city,
      region: c.region,
      country: c.country,
      knownEmails: c.knownEmails.map((e) => ({ address: e.address, verifiedAt: e.verifiedAt, letters: e.letters !== false })),
      // The same rule the store applies when it builds the profile letters are written from.
      lettersEmails: c.knownEmails.filter((e) => e.verifiedAt != null && e.letters !== false).length,
      mailbox: c.mailbox,
      // A profile being deleted reads as stopped for the seconds it still exists.
      status: c.status === 'deleting' ? 'paused' : c.status,
      onboardingStep: onboardingStep(c, deps.env.mode),
      firstLettersApprovedAt: c.firstLettersApprovedAt,
      authorizedAt: c.authorization?.signedAt ?? null,
      authorizationRevokedAt: c.authorization ? null : c.authorizationRevokedAt,
      stoppedByPersonAt: c.stoppedByPersonAt ?? null,
    },
  }
}

export function totalsFor(rows: RequestRow[]): Totals {
  const count = (g: Group) => rows.filter((r) => r.group === g).length
  const state = (s: RequestState) => rows.filter((r) => r.state === s).length
  const standing = (s: RequestStanding) => rows.filter((r) => r.standing === s).length
  return {
    brokersKnown: BROKERS.size,
    contacted: rows.filter((r) => r.sentAt != null).length,
    removed: count('removed'),
    waiting: count('waiting'),
    queued: count('queued'),
    needsYou: count('needs_you'),
    stuck: count('stuck'),
    overdue: rows.filter((r) => r.overdue).length,
    confirmedDeleted: state('deleted'),
    noRecord: state('no_record'),
    optedOut: state('opted_out'),
    withSepia: standing('with_sepia'),
    unreachable: standing('unreachable'),
    escalated: standing('escalated'),
    ended: standing('closed'),
  }
}

/** Refs that an open card asks the person about. */
export const askedRefs = (tasks: { ref: string | null }[]): Set<string> => new Set(tasks.flatMap((t) => (t.ref ? [t.ref] : [])))

/** Stopped so many tries in a row that it is our browser, not a page (packages/agent forms.ts tells the operator then). */
const OUTAGES_THAT_COUNT = 3
/** A spend cap writes its event once a day while it holds. */
const LIMIT_HOLDS_MS = 26 * 3_600_000

/** What stands still on our side for this profile now. Letters first: they are most of the work. */
async function troubleOf(deps: Deps, userId: string, x: { held: boolean; requests: readonly Request[]; working: boolean }, now: number): Promise<Dashboard['agent']['trouble']> {
  // Nobody waits for us while nothing is to be done for them anyway.
  if (!x.working) return null
  const letters = x.requests.filter((r) => r.state === 'draft' && r.channel === 'email').length
  if (x.held && letters) {
    const hold = await deps.store.getOpsState(OUTBOUND_PAUSED_KEY)
    return { what: 'letters', since: hold?.value.on === true && typeof hold.value.at === 'number' ? hold.value.at : null, waiting: letters }
  }
  const events = await deps.store.eventsOf(userId, ['browser_outage', 'spend_cap'])
  const last = (kind: string) => events.filter((e) => e.kind === kind).at(-1)?.at ?? null
  const { outages, busy } = await deps.store.browserOutages(userId)
  if (outages >= OUTAGES_THAT_COUNT && !busy) {
    const forms = x.requests.filter((r) => r.state === 'form_needed' || (r.state === 'draft' && r.channel === 'form')).length
    const pages = (await deps.store.listListings(userId, ['confirmed', 'reappeared'])).filter((l) => l.approved).length
    if (forms + pages) return { what: 'forms', since: last('browser_outage'), waiting: forms + pages }
  }
  const limit = last('spend_cap')
  return limit !== null && limit > now - LIMIT_HOLDS_MS ? { what: 'limit', since: limit, waiting: 0 } : null
}

export async function buildDashboard(deps: Deps, userId: string): Promise<Dashboard> {
  const now = Date.now()
  const [ctx, open, activity, customer, working, held, everythingHeld] = await Promise.all([
    cardContext(deps, userId),
    deps.store.listTasks(userId, 'open'),
    deps.store.listEvents(userId, { limit: 80 }),
    deps.store.getCustomer(userId),
    deps.jobs.isWorking(userId),
    deps.outbound.lettersWait(),
    deps.outbound.paused(),
  ])
  const asked = askedRefs(open)
  const requests = [...ctx.requests.values()].map((r) => toRow(r, now, asked))
  const tasks = await Promise.all(open.map((t) => presentTask(deps, userId, t, ctx)))
  return {
    generatedAt: now,
    totals: totalsFor(requests),
    requests,
    tasks,
    activity: activity.filter((e) => !INTERNAL_EVENTS.has(e.kind)).slice(0, 50),
    agent: {
      lastRunAt: customer?.lastAgentRunAt ?? null,
      nextRunAt: customer?.nextAgentRunAt ?? null,
      status: customer?.status === 'paused' || customer?.status === 'deleting' ? 'paused' : working ? 'working' : 'idle',
      held,
      ...(held && !everythingHeld ? { lettersOnly: true } : {}),
      trouble: await troubleOf(deps, userId, { held, requests: [...ctx.requests.values()], working: customer?.status === 'active' && customer.firstLettersApprovedAt != null }, now),
    },
  }
}

export async function buildRequestDetail(deps: Deps, userId: string, ref: string): Promise<RequestDetail | null> {
  const r = await deps.store.getRequest(userId, ref)
  if (!r) return null
  const [timeline, msgs, runs, open, packets] = await Promise.all([
    deps.store.listEvents(userId, { ref, limit: 500 }),
    deps.store.listMessages(userId, { ref }),
    deps.store.listFormRuns(userId, ref),
    deps.store.listTasks(userId, 'open'),
    r.state === 'complaint_ready' ? deps.store.listComplaints(userId) : [],
  ])
  const packet = packets.find((p) => p.status === 'ready' && p.refs.includes(ref))
  const l = law(r.jurisdiction)
  const ctx = open.some((t) => t.ref === ref) ? await cardContext(deps, userId) : null!
  return {
    request: { ...toRow(r, Date.now(), askedRefs(open)), law: l.name, escalation: r.escalation, jurisdiction: r.jurisdiction, binding: l.binding, regulator: l.regulator },
    tasks: await Promise.all(open.filter((t) => t.ref === ref).map((t) => presentTask(deps, userId, t, ctx))),
    answers: requestAnswers(r),
    complaint: packet ? { id: packet.id, companies: packet.refs.length } : null,
    timeline: timeline.filter((e) => !INTERNAL_EVENTS.has(e.kind)).sort((a: ActivityItem, b: ActivityItem) => a.at - b.at),
    messages: msgs.map((m) => ({
      id: m.id,
      direction: m.direction,
      at: m.at,
      from: m.from,
      to: m.to,
      subject: m.subject,
      text: m.text,
      classifiedAs: m.classifiedAs,
      // The evidence a classification rests on, and whether the message counted at all.
      quote: m.quote,
      ...(m.direction === 'in' ? { unverified: m.authentic === false, held: m.heldAt !== null } : {}),
    })),
    formRuns: runs.map((f) => ({
      id: f.id,
      at: f.at,
      outcome: f.outcome,
      screenshotUrl: f.screenshotKey ? `${deps.env.publicUrl}/api/requests/${encodeURIComponent(ref)}/form-runs/${f.id}/screenshot` : null,
      notes: f.notes,
    })),
  }
}
