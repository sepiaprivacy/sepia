// Turning stored rows into the contract shapes: Me, Dashboard, RequestDetail.

import { brokers, type BrokerRecord } from '@sepia/broker-data'
import type { ActivityItem, Dashboard, Group, Me, Mode, OnboardingStep, RequestDetail, RequestRow, Totals } from '@sepia/contracts'
import { law, type Request, type RequestState, type StuckReason } from '@sepia/core'
import type { Customer } from '@sepia/db'
import type { Deps } from './wiring.ts'

export const BROKERS: ReadonlyMap<string, BrokerRecord> = new Map(brokers.map((b) => [b.id, b]))

export const STATES: Record<RequestState, { group: Group; label: string }> = {
  draft: { group: 'queued', label: 'Queued' },
  sent: { group: 'waiting', label: 'Request sent' },
  acknowledged: { group: 'waiting', label: 'Broker acknowledged' },
  answered: { group: 'waiting', label: 'We answered the broker' },
  // Sepia's own work, not the customer's: nothing here is theirs to do.
  form_needed: { group: 'waiting', label: 'Filling their web form' },
  verify_needed: { group: 'waiting', label: 'Confirming the request' },
  stuck: { group: 'stuck', label: 'We could not finish this one' },
  complaint_ready: { group: 'stuck', label: 'In your complaint packet' },
  bounced: { group: 'stuck', label: 'Could not reach the broker' },
  deleted: { group: 'removed', label: 'Broker says deleted' },
  opted_out: { group: 'removed', label: 'Opted out' },
  // Closed without a removal. "No record found" is the broker's word that it found nothing with the details given:
  // it is not proof that it holds nothing, so it is never counted as removed.
  no_record: { group: 'closed', label: 'No record found' },
  no_answer: { group: 'closed', label: 'No answer (no law requires one)' },
  refused: { group: 'closed', label: 'Refused (no law requires it)' },
  complaint_filed: { group: 'closed', label: 'Complaint filed' },
  skipped: { group: 'off', label: 'Skipped' },
  not_a_broker: { group: 'off', label: 'Not a data broker' },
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

export function toRow(r: Request, now: number): RequestRow {
  const b = BROKERS.get(r.brokerId)
  const { group, label: stateLabel } = STATES[r.state] ?? { group: 'off' as const, label: r.state }
  const label = r.state === 'stuck' && r.stuckReason ? (STUCK_LABEL[r.stuckReason] ?? stateLabel) : stateLabel
  // A deadline is the broker's to meet. While we are still filling its form or confirming, it is not late.
  const ours = r.state === 'form_needed' || r.state === 'verify_needed'
  return {
    ref: r.ref,
    brokerId: r.brokerId,
    broker: b?.name ?? r.brokerId,
    site: brokerSite(b),
    state: r.state,
    label,
    group,
    channel: r.channel,
    sentAt: r.sentAt ?? null,
    dueAt: r.dueAt ?? null,
    overdue: group === 'waiting' && !ours && r.dueAt != null && r.dueAt < now,
  }
}

export function onboardingStep(c: Customer, mode: Mode): OnboardingStep {
  if (!c.legalName || !c.jurisdiction) return 'profile'
  if (!c.knownEmails.some((e) => e.verifiedAt != null)) return 'emails'
  if (mode !== 'self' && !c.authorization) return 'authorize'
  if (!c.mailbox) return 'mailbox'
  if (!c.firstLettersApprovedAt) return 'approve'
  return 'done'
}

/** `user` is the signed-in login; `customer` is the profile the request acts on (their own, or a dependent's). */
export async function buildMe(deps: Deps, userId: string, profileId: string = userId): Promise<Me> {
  const [u, c] = await Promise.all([deps.store.getUser(userId), deps.store.getCustomer(profileId)])
  return {
    mode: deps.env.mode,
    user: u,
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
    },
  }
}

export function totalsFor(rows: RequestRow[]): Totals {
  const count = (g: Group) => rows.filter((r) => r.group === g).length
  const state = (s: RequestState) => rows.filter((r) => r.state === s).length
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
  }
}

export async function buildDashboard(deps: Deps, userId: string): Promise<Dashboard> {
  const now = Date.now()
  const [list, tasks, activity, customer, working] = await Promise.all([
    deps.store.listRequests(userId),
    deps.store.listTasks(userId, 'open'),
    deps.store.listEvents(userId, { limit: 50 }),
    deps.store.getCustomer(userId),
    deps.jobs.isWorking(userId),
  ])
  const requests = list.map((r) => toRow(r, now))
  return {
    generatedAt: now,
    totals: totalsFor(requests),
    requests,
    tasks,
    activity,
    agent: {
      lastRunAt: customer?.lastAgentRunAt ?? null,
      nextRunAt: customer?.nextAgentRunAt ?? null,
      status: customer?.status === 'paused' || customer?.status === 'deleting' ? 'paused' : working ? 'working' : 'idle',
    },
  }
}

export async function buildRequestDetail(deps: Deps, userId: string, ref: string): Promise<RequestDetail | null> {
  const r = await deps.store.getRequest(userId, ref)
  if (!r) return null
  const [timeline, msgs, runs] = await Promise.all([
    deps.store.listEvents(userId, { ref, limit: 500 }),
    deps.store.listMessages(userId, { ref }),
    deps.store.listFormRuns(userId, ref),
  ])
  return {
    request: { ...toRow(r, Date.now()), law: law(r.jurisdiction).name, escalation: r.escalation },
    timeline: [...timeline].sort((a: ActivityItem, b: ActivityItem) => a.at - b.at),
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
