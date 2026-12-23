// Regulator complaint packets. When a broker ignores a request through the reminder and the final notice, refuses
// twice, or gives no working way to make the request, `core` moves the request to `complaint_ready`. This module
// gathers those into one packet per regulator: a plain-text document with the whole record (what was asked, when,
// every letter, the delivery records, every verified reply) and the regulator's own filing page.
//
// Sepia prepares the packet. The person files it themselves and says so; Sepia never files anything in their name.
// One card per regulator, rewritten in place as brokers join it, never one card per broker. "I filed it" closes the
// requests as `complaint_filed`; "Not now" hides the card for a month.

import { applyEffects } from '@sepia/agent'
import type { ComplaintPacket, Task } from '@sepia/contracts'
import { AGENT_NAME, law, regulatorIn, transition, type JurisdictionId, type Request } from '@sepia/core'
import type { ComplaintRecord, StoredMessage } from '@sepia/db'
import type { Hono } from 'hono'
import { randomUUID } from 'node:crypto'
import type { Vars } from './tenancy.ts'
import { BROKERS, brokerSite } from './views.ts'
import type { Deps } from './wiring.ts'

const DAY = 86_400_000
/** "Not now" hides the card this long. */
export const SNOOZE_DAYS = 30
/** A new card for the same regulator is not shown sooner than this after the last one. */
export const CARD_EVERY_DAYS = 7

export const COMPLAINT_OPTIONS = ['I filed it', 'Not now']

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/**
 * Why a request is in the packet, as a statement the person can file: `core` puts it there after two refusals, or
 * after a reminder and a final notice went unanswered. A broker with no email address got all of that through its
 * web form, and a visit to a form can fail. So for those the packet claims only what the record shows: the day the
 * form was first submitted, and the days it was confirmed submitted again (`formDates`, the confirmed form runs).
 * Never "a reminder and a final notice" for a letter that was not sent.
 */
export function reasonFor(r: Pick<Request, 'refusals' | 'channel' | 'sentAt'>, formDates: readonly number[] = []): string {
  if (r.refusals >= 2) return 'refused the request twice'
  if (r.channel !== 'form') return 'did not complete the request after a reminder and a final notice'
  const first = r.sentAt ?? formDates[0]
  const again = [...new Set(formDates.filter((at) => first !== undefined && at > first).map(day))].filter((d) => d !== day(first!))
  return `did not complete the request submitted through its web form${first !== undefined ? ` on ${day(first)}` : ''}${again.length ? `; the same form was submitted again on ${listDays(again)}` : ''}`
}
const listDays = (days: string[]) => (days.length <= 1 ? days.join('') : `${days.slice(0, -1).join(', ')} and ${days.at(-1)}`)
const minute = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'

export interface Entry {
  request: Request
  broker: string
  site: string
  reason: string
  events: { at: number; kind: string; summary: string }[]
  messages: StoredMessage[]
}

async function entryFor(deps: Deps, userId: string, request: Request): Promise<Entry> {
  const [events, messages, runs] = await Promise.all([
    deps.store.listEvents(userId, { ref: request.ref, limit: 500 }),
    deps.store.listMessages(userId, { ref: request.ref }),
    request.channel === 'form' ? deps.store.listFormRuns(userId, request.ref) : [],
  ])
  const b = BROKERS.get(request.brokerId)
  // Only visits whose page confirmed the submission count as "submitted".
  const formDates = runs.filter((x) => x.kind === 'form' && x.outcome === 'submitted').map((x) => x.at).sort((x, y) => x - y)
  return {
    request,
    broker: b?.name ?? request.brokerId,
    site: brokerSite(b),
    reason: reasonFor(request, formDates),
    events: [...events].sort((a, z) => a.at - z.at),
    // Only what was really sent, and replies that passed the sender check and are not waiting for it.
    messages: messages.filter((m) => m.direction === 'out' || (m.authentic && m.heldAt === null)),
  }
}

/**
 * The agent's own reading steps (a second reading, a quote that did not hold up) say nothing about what the company
 * did. "Rejected a ..." is how a repeated reading was written down before it became an `agent.rejected` event.
 */
const READING_STEP = /^(A reply seems to say that|One reply was not clear|Your agent's reading of a reply|Rejected a )/
const RECORDED = new Set(['letter_sent', 'letter_delivered', 'letter_soft_bounce', 'letter_bounced', 'letter_failed', 'letter_complaint', 'deadline', 'complaint_ready', 'mail_received', 'agent.send_letters', 'agent.record_reply', 'agent.fill_form'])

/** Who signed for the person, when it was not the person: the packet then speaks as that guardian, about them by name. */
export interface PacketGuardian {
  name: string
  relationship: 'child' | 'managed_adult'
}

/**
 * The packet as one plain-text document. Pure: same entries, same text (apart from `now`). It is written in the voice
 * of whoever files it: the person, or the guardian who signed for a child or an adult under care. A packet never
 * speaks as the dependent.
 */
export function packetDocument(input: { jurisdiction: JurisdictionId; legalName: string; mailbox: string | null; viaAgent: boolean; guardian?: PacketGuardian | null; entries: Entry[]; now: number }): string {
  const l = law(input.jurisdiction)
  const { entries, guardian: g } = input
  const first = Math.min(...entries.map((e) => e.request.sentAt ?? input.now))
  const last = Math.max(...entries.map((e) => e.request.sentAt ?? input.now))
  const n = entries.length
  const asked = first === last ? `On ${day(first)}` : `Between ${day(first)} and ${day(last)}`
  const basis = l.binding ? `, relying on the ${l.name}` : ''
  const whose = g ? `${input.legalName}'s` : 'my'
  const whom = g ? input.legalName : 'me'
  const standing = g ? `I am ${g.name}, ${g.relationship === 'child' ? `the parent or legal guardian of ${input.legalName}` : `legally authorized to act for ${input.legalName}`}. ` : ''
  const from = input.mailbox ? `, from the address ${input.mailbox}` : ''
  const sentBy = input.viaAgent ? ` The requests were sent for ${whom} by ${AGENT_NAME}, the authorized agent I appointed${from}.` : input.mailbox ? ` I sent the requests from ${input.mailbox}.` : ''
  const lines: string[] = [
    'COMPLAINT PACKET',
    '',
    `For: ${l.regulator.name}${l.regulator.descriptive ? ` of the country where ${g ? input.legalName + ' lives' : 'you live'} (the page below lists them)` : ''}`,
    `File it here: ${l.regulator.url}`,
    `Prepared ${day(input.now)} for ${g ? `${g.name}, on behalf of ${input.legalName},` : input.legalName} by ${AGENT_NAME}, from its own records.`,
    `You file this yourself. ${AGENT_NAME} does not file complaints in your name.`,
    '',
    'HOW TO USE THIS',
    '1. Open the filing page above.',
    '2. Where the form asks what happened, paste the summary below.',
    '3. If the form takes attachments, attach this file. If it does not, paste the record of each company you name.',
    `4. When you have filed, tell ${AGENT_NAME} ("I filed it"). These requests are then marked as filed.`,
    '',
    'SUMMARY',
    `${standing}${asked} I asked the ${n === 1 ? 'company' : `${n} companies`} listed below to delete ${whose} personal information and to stop selling or sharing it${basis}.` +
      sentBy +
      ` ${n === 1 ? 'It has not completed the request.' : 'None of them has completed the request.'} What each company did is set out below, with every letter and reply in order.`,
    '',
    'COMPANIES',
    ...entries.map((e, i) => `${i + 1}. ${e.broker}${e.site ? ` (${e.site})` : ''}: ${e.reason}. Reference ${e.request.ref}.`),
    '',
    'RECORD',
  ]
  entries.forEach((e, i) => {
    lines.push('', `==== ${i + 1}. ${e.broker} ====`, `Website: ${e.site || 'not on record'}`, `Reference: ${e.request.ref}`, `Request first sent: ${e.request.sentAt ? day(e.request.sentAt) : 'not on record'}${e.request.channel === 'form' ? ' (through their web form)' : ''}`, `What happened: ${e.broker} ${e.reason}.`, '', 'Timeline:')
    for (const ev of e.events.filter((x) => RECORDED.has(x.kind) && !READING_STEP.test(x.summary))) lines.push(`  ${minute(ev.at)}  ${ev.summary}`)
    lines.push('', 'Correspondence, in order:')
    if (!e.messages.length) lines.push('  (no email on record: the request went through their web form)')
    for (const m of e.messages) {
      lines.push('', `--- ${minute(m.at)} ${m.direction === 'out' ? `SENT to ${m.to}` : `RECEIVED from ${m.from}`} ---`, `Subject: ${m.subject}`, `Message-ID: ${m.messageId}`, '', m.text.trim())
    }
  })
  return lines.join('\n') + '\n'
}

/** The record itself, without the day it was written out: two documents that differ only there are the same packet. */
const record = (document: string) => document.replace(/^Prepared \d{4}-\d{2}-\d{2} /m, 'Prepared ')

export function cardText(jurisdiction: JurisdictionId, n: number) {
  const l = law(jurisdiction)
  return {
    title: `${n} ${n === 1 ? 'company' : 'companies'} did not comply: your complaint packet is ready`,
    body: `For ${regulatorIn(l, 'your')}. The packet holds the full record: what you asked, when, every letter, the delivery records and their replies. You file it yourself at ${l.regulator.url}. Sepia never files in your name. Open the packet, file it, then tell us.`,
  }
}

const toPacket = (c: ComplaintRecord, reasons: Map<string, string>): ComplaintPacket => {
  const l = law(c.jurisdiction as JurisdictionId)
  return { id: c.id, regulator: l.regulator.name, filingUrl: l.regulator.url, status: c.status, brokers: c.refs.map((ref) => ({ ref, broker: reasons.get(ref)?.split('\u0000')[0] ?? ref, reason: reasons.get(ref)?.split('\u0000')[1] ?? '' })), createdAt: c.createdAt, updatedAt: c.updatedAt, filedAt: c.filedAt }
}

/**
 * One profile's packets are changed by one caller at a time: the refresh after an agent turn and the person's answer
 * on the card can arrive together, and an interleaved read and write would bring a filed packet back. In-process:
 * enough for one API instance. With several, move this to a database lock.
 */
const busy = new Map<string, Promise<unknown>>()
function oneAtATime<T>(userId: string, work: () => Promise<T>): Promise<T> {
  const run = (busy.get(userId) ?? Promise.resolve()).then(work, work)
  const tail = run.catch(() => {})
  busy.set(userId, tail)
  void tail.then(() => busy.get(userId) === tail && busy.delete(userId))
  return run
}

/**
 * Bring a profile's packets in line with its requests: one open packet per regulator holding every request that is
 * `complaint_ready`, and one card for it. The document is written out again on every call, so a reply or delivery
 * record that arrives for a broker already in the packet is in it; it is saved only when the record changed. Called
 * after every agent turn; nothing is read when no request is ready. A packet whose requests all resolved by
 * themselves (the broker answered after all) is closed with its card.
 */
export function refreshComplaints(deps: Deps, userId: string, now = Date.now()): Promise<void> {
  return oneAtATime(userId, () => refresh(deps, userId, now))
}

async function refresh(deps: Deps, userId: string, now: number): Promise<void> {
  const { store } = deps
  const [requests, all] = await Promise.all([store.listRequests(userId), store.listComplaints(userId)])
  const atEnd = requests.filter((r) => r.state === 'complaint_ready')
  if (!atEnd.length && !all.some((p) => p.status === 'ready')) return
  // A broker whose reply is held for the operator has answered: nobody is invited to complain about it until the
  // sender is decided. Approved, the reply is applied; rejected, the request comes back here.
  const held = atEnd.length ? await store.heldRefs(userId) : new Set<string>()
  const customer = await store.getCustomer(userId)
  if (!customer?.legalName) return
  const openTasks = new Set((await store.listTasks(userId, 'open')).map((t) => t.id))
  // The person answered a packet's card and that answer is not applied yet: the route closes the card first and
  // applies the answer after, and this refresh can run in between. Apply it here, so the answer is never lost to a
  // second card. Whoever comes second finds the packet settled.
  let settled = false
  for (const p of all) {
    if (p.status !== 'ready' || !p.taskId || openTasks.has(p.taskId)) continue
    const card = await store.taskAnswer(userId, p.taskId)
    if (card?.status !== 'done') continue
    await settle(deps, userId, p, card.answer, now)
    settled = true
  }
  // "I filed it" has just closed requests: read them again, or they would go straight into a second packet.
  const waiting = settled ? (await store.listRequests(userId)).filter((r) => r.state === 'complaint_ready') : atEnd
  const ready = waiting.filter((r) => !held.has(r.ref))
  const packets = await store.listComplaints(userId)
  const open = packets.filter((p) => p.status === 'ready')

  const byPlace = new Map<string, Request[]>()
  for (const r of ready) byPlace.set(r.jurisdiction, [...(byPlace.get(r.jurisdiction) ?? []), r])

  for (const p of open) {
    if (byPlace.has(p.jurisdiction)) continue
    // Nothing in it is waiting any more.
    if (p.taskId && openTasks.has(p.taskId)) await store.resolveTask(userId, p.taskId, null, 'dismissed')
    await store.saveComplaint({ ...p, status: 'resolved', taskId: null, updatedAt: now })
  }

  for (const [jurisdiction, list] of byPlace) {
    const entries = await Promise.all(list.sort((a, b) => (a.sentAt ?? 0) - (b.sentAt ?? 0)).map((r) => entryFor(deps, userId, r)))
    const refs = entries.map((e) => e.request.ref)
    const existing = open.find((p) => p.jurisdiction === jurisdiction)
    const a = customer.authorization
    const guardian = a?.onBehalfOf ? { name: a.signedName, relationship: a.relationship ?? ('managed_adult' as const) } : null
    const written = packetDocument({ jurisdiction: jurisdiction as JurisdictionId, legalName: customer.legalName, mailbox: customer.mailbox, viaAgent: !!a, guardian, entries, now })
    const changed = !existing || record(existing.document) !== record(written)
    const document = changed ? written : existing.document
    // A new packet for a regulator that had one lately waits, so cards about one regulator come at most weekly.
    const lastOther = Math.max(0, ...packets.filter((p) => p.jurisdiction === jurisdiction && p.status !== 'ready').map((p) => p.createdAt))
    const wait = lastOther + CARD_EVERY_DAYS * DAY
    const packet: ComplaintRecord = existing
      ? { ...existing, refs, document, updatedAt: changed ? now : existing.updatedAt }
      : { id: `cmp_${randomUUID()}`, userId, jurisdiction, status: 'ready', refs, document, taskId: null, snoozedUntil: wait > now ? wait : null, createdAt: now, updatedAt: now, filedAt: null }
    const text = cardText(jurisdiction as JurisdictionId, refs.length)
    if (packet.taskId && openTasks.has(packet.taskId)) {
      // The card names how many companies are in the packet: it is rewritten only when that number changes.
      if (existing && existing.refs.length !== refs.length) await store.updateTask(userId, packet.taskId, text)
    } else if (!packet.snoozedUntil || packet.snoozedUntil <= now) {
      packet.taskId = await store.addTask(userId, { ref: null, kind: 'complaint', ...text, options: [...COMPLAINT_OPTIONS] })
      packet.snoozedUntil = null
    }
    if (changed || packet.taskId !== existing?.taskId || packet.snoozedUntil !== existing?.snoozedUntil) await store.saveComplaint(packet)
  }
}

/** The person says they filed it: every request still in the packet closes as filed. */
export function markFiled(deps: Deps, userId: string, packetId: string, now = Date.now()): Promise<number | null> {
  return oneAtATime(userId, async () => {
    const packet = await deps.store.getComplaint(userId, packetId)
    return packet?.status === 'ready' ? file(deps, userId, packet, now) : null
  })
}

async function file(deps: Deps, userId: string, packet: ComplaintRecord, now: number): Promise<number> {
  const { store, mail } = deps
  const profile = await store.getProfile(userId)
  let closed = 0
  for (const ref of packet.refs) {
    const request = await store.getRequest(userId, ref)
    const broker = request ? BROKERS.get(request.brokerId) : undefined
    if (!request || !profile || !broker) continue
    const t = transition(request, { type: 'complaint_filed', at: now })
    if (t.request === request) continue
    await store.saveRequest(userId, t.request)
    await applyEffects(t.effects, { userId, store, mail, profile, broker, request: t.request, now })
    closed++
  }
  // The card may already be resolved (the answer came through it): resolving it again changes nothing.
  if (packet.taskId) await store.resolveTask(userId, packet.taskId, 'I filed it')
  await store.saveComplaint({ ...packet, status: 'filed', filedAt: now, taskId: null, updatedAt: now })
  const regulator = regulatorIn(law(packet.jurisdiction as JurisdictionId), 'your')
  await store.addEvent(userId, { actor: 'user', kind: 'complaint_filed', ref: null, summary: `You filed the complaint with ${regulator}. ${closed} ${closed === 1 ? 'request is' : 'requests are'} marked as filed.`, data: { complaintId: packet.id, refs: packet.refs } })
  return closed
}

/** The answers on the complaint card (answers.ts). */
export function applyComplaintAnswer(deps: Deps, userId: string, task: Task, answer: string | null): Promise<string | null> {
  return oneAtATime(userId, async () => {
    const packet = await deps.store.complaintForTask(userId, task.id)
    if (!packet || packet.status !== 'ready') return null
    return settle(deps, userId, packet, answer, Date.now())
  })
}

async function settle(deps: Deps, userId: string, packet: ComplaintRecord, answer: string | null, now: number): Promise<string> {
  if (answer === 'I filed it') return `complaint filed: ${await file(deps, userId, packet, now)} requests closed`
  // "Not now", or the card was only acknowledged: the packet is kept, and the card comes back in a month if it is still unfiled.
  await deps.store.saveComplaint({ ...packet, taskId: null, snoozedUntil: now + SNOOZE_DAYS * DAY, updatedAt: now })
  await deps.store.addEvent(userId, { actor: 'user', kind: 'complaint_snoozed', ref: null, summary: `You set the complaint packet aside for now. It is kept, and Sepia asks again in ${SNOOZE_DAYS} days if it is still not filed.`, data: { complaintId: packet.id } })
  return 'complaint packet set aside'
}

export function complaintRoutes(app: Hono<Vars>, deps: Deps): void {
  const { store } = deps
  const names = async (userId: string) => new Map((await store.listRequests(userId)).map((r) => [r.ref, `${BROKERS.get(r.brokerId)?.name ?? r.brokerId}\u0000${r.state === 'complaint_filed' ? 'complaint filed' : r.state === 'complaint_ready' ? reasonFor(r) : `now ${r.state.replace(/_/g, ' ')}`}`]))
  const send = (c: { body: (data: string, status: 200, headers: Record<string, string>) => Response }, packet: ComplaintRecord) =>
    c.body(packet.document, 200, { 'content-type': 'text/plain; charset=utf-8', 'content-disposition': `attachment; filename="sepia-complaint-packet-${day(packet.updatedAt)}.txt"`, 'cache-control': 'private, no-store' })

  app.get('/api/complaints', async (c) => {
    const userId = c.get('profileId')
    const reasons = await names(userId)
    return c.json({ packets: (await store.listComplaints(userId)).map((p) => toPacket(p, reasons)) })
  })

  app.get('/api/complaints/:id/document', async (c) => {
    const packet = await store.getComplaint(c.get('profileId'), c.req.param('id'))
    return packet ? send(c, packet) : c.json({ error: 'not_found' }, 404)
  })

  // The card only knows its own id: this is the packet it offers.
  app.get('/api/tasks/:id/packet', async (c) => {
    const packet = await store.complaintForTask(c.get('profileId'), c.req.param('id'))
    return packet ? send(c, packet) : c.json({ error: 'not_found' }, 404)
  })

  app.post('/api/complaints/:id/filed', async (c) => {
    const userId = c.get('profileId')
    const packet = await store.getComplaint(userId, c.req.param('id'))
    if (!packet) return c.json({ error: 'not_found' }, 404)
    await markFiled(deps, userId, packet.id)
    return c.json(toPacket((await store.getComplaint(userId, packet.id))!, await names(userId)))
  })
}
