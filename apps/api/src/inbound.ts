// Inbound mail pipeline, shared by mail-poll (pull drivers), POST /api/inbound/ses (push) and POST /api/dev/reply:
// find the customer by mailbox → core.authenticate() against our sent Message-IDs and the broker's domains → store
// with the verdict → activity event → enqueue an agent turn { type: 'inbound' }.
//
// What becomes of a message:
// - verified (signed, on our thread or reference, from a domain accepted for that broker): the agent reads it.
// - provisional (signed and on our thread, from a domain not seen for that broker): the agent reads it, nothing it
//   says can close a request, and the domain goes on the operator's list to approve once for everyone.
// - signed mail from a broker's own domain with no reference (a ticket system's fresh thread, a web form's
//   acknowledgement): it belongs to that customer's one open request for that broker.
// - it names one of the customer's requests but fails the check: kept under that request so they can read it. The
//   agent never sees it; they are asked once whether it is genuine.
// - anything else is junk: stored so they can read it, never acted on, no card, no notification, no agent run.
// - what the receiving provider marks as spam or a virus is dropped unstored.

import { randomUUID } from 'node:crypto'
import type { InboundMail } from '@sepia/contracts'
import { authenticate, CLOSED, domainMatches, domainOf, refsIn, type Authenticity, type Broker } from '@sepia/core'
import { PROVISIONAL } from '@sepia/db'
import { peopleSearchSites } from '@sepia/broker-data/people-search'
import { peopleSearchRefFor } from './people-search.ts'
import { BROKERS } from './views.ts'
import type { Deps } from './wiring.ts'

export type InboundOutcome =
  | { status: 'unknown_mailbox' }
  | { status: 'discarded' }
  | { status: 'ignored' }
  | { status: 'stored'; userId: string; id: string; ref: string | null; authentic: boolean; reason?: string; duplicate: boolean }

/** Junk gets one line in the activity feed at most this often. */
const DIGEST_EVERY_MS = 7 * 86_400_000

/** A broker with the sender domains the operator approved added to its own. */
export function withApproved<B extends Broker>(broker: B, approved: ReadonlyMap<string, readonly string[]>): B {
  const extra = approved.get(broker.id)
  return extra?.length ? { ...broker, domains: [...new Set([...broker.domains, ...extra])] } : broker
}

const signed = (mail: InboundMail) => mail.spf !== 'fail' && mail.dkim !== 'fail' && (mail.spf === 'pass' || mail.dkim === 'pass')

export async function handleInbound(deps: Deps, mail: InboundMail): Promise<InboundOutcome> {
  // The mailbox of a deleted profile: drop the mail without storing or logging anything about it.
  if (await deps.store.isMailboxTombstoned(mail.to)) {
    deps.log.info('inbound mail for a deleted mailbox dropped')
    return { status: 'discarded' }
  }
  // The receiving provider's own verdict. Nothing about it is kept.
  if (mail.spam) {
    deps.log.info('inbound mail marked spam or virus by the provider dropped', { fromDomain: domainOf(mail.from) })
    return { status: 'discarded' }
  }
  const customer = await deps.store.findCustomerByMailbox(mail.to)
  if (!customer) {
    deps.log.warn('inbound mail for unknown mailbox', { toDomain: domainOf(mail.to) })
    return { status: 'unknown_mailbox' }
  }
  const userId = customer.userId
  const [sent, requests, approved] = await Promise.all([deps.store.sentMessageIds(userId), deps.store.listRequests(userId), deps.store.approvedDomains()])
  const brokerOfRef = new Map(requests.map((r) => [r.ref, r.brokerId]))
  const brokerFor = (ref: string): Broker | undefined => {
    const b = BROKERS.get(brokerOfRef.get(ref) ?? '')
    return b && withApproved(b, approved)
  }

  const meta = { from: mail.from, subject: mail.subject, references: mail.references, spf: mail.spf, dkim: mail.dkim, ...(mail.inReplyTo ? { inReplyTo: mail.inReplyTo } : {}) }
  let letterVerdict: Authenticity | { ok: true; ref: string; via: 'sender'; provisional?: false } = authenticate(meta, sent, brokerFor)
  // Not about a letter: maybe a people-search site confirming an opt-out we submitted (sender, SPF/DKIM and a
  // pending opt-out on that site are all checked). Tagged `ps-<listingId>`; the agent may open its link.
  const psRef = !letterVerdict.ok && letterVerdict.reason === 'no_reference' ? await peopleSearchRefFor(deps, userId, mail) : null
  // No reference, but signed mail from a broker's own domain (never a shared vendor's): a new ticket thread, or the
  // answer to a web form, which cannot carry our reference. It belongs to the one open request for that broker.
  if (!psRef && !letterVerdict.ok && letterVerdict.reason === 'no_reference' && signed(mail)) {
    const sender = domainOf(mail.from)
    const open = requests.filter((r) => r.state !== 'draft' && !CLOSED.has(r.state) && r.state !== 'opted_out' && brokerFor(r.ref)?.domains.some((d) => domainMatches(sender, d)))
    if (open.length === 1) letterVerdict = { ok: true, ref: open[0]!.ref, via: 'sender' }
  }
  const verdict = psRef ? ({ ok: true, ref: psRef, via: 'people_search' } as const) : letterVerdict
  const provisional = verdict.ok && 'provisional' in verdict && verdict.provisional === true
  // Mail that fails the check but names exactly one of this customer's own requests keeps that reference: it is shown
  // under the request (marked as not verified), and they can vouch for it.
  const named = verdict.ok ? [] : verdict.refs.filter((r) => brokerOfRef.has(r))
  const ref = verdict.ok ? verdict.ref : named.length === 1 ? named[0]! : null
  const reason = verdict.ok ? (provisional ? PROVISIONAL : undefined) : verdict.reason

  // Self mode reads the person's own inbox. Their private mail is none of our business: keep only mail that names one
  // of their requests or comes from a known broker domain, and never store or log anything else.
  if (deps.env.mode === 'self' && !verdict.ok && !refsIn(mail.subject).length) {
    const sender = domainOf(mail.from)
    const known = [...BROKERS.values(), ...peopleSearchSites].some((b) => b.domains.some((d) => domainMatches(sender, d)))
    if (!known) return { status: 'ignored' }
  }

  const stored = await deps.store.addInbound(userId, { mail, ref, authentic: verdict.ok, ...(reason ? { reason } : {}) })
  const outcome = { status: 'stored' as const, userId, id: stored.id, ref, authentic: verdict.ok, ...(reason ? { reason } : {}) }
  if (stored.duplicate) {
    deps.log.info('inbound duplicate ignored', { userId, id: stored.id })
    return { ...outcome, duplicate: true }
  }

  if (!verdict.ok && !ref) {
    // Junk: nothing for the agent to do, so no turn. One line in the feed a week says where such mail goes.
    await deps.store.markHandled(userId, stored.id)
    const last = (await deps.store.eventStats(userId, 'mail_digest')).lastAt
    if (last === null || Date.now() - last >= DIGEST_EVERY_MS)
      await deps.store.addEvent(userId, { actor: 'system', kind: 'mail_digest', ref: null, summary: 'Mail to your Sepia address that is not a reply from a broker your agent wrote to is set aside. Your agent does not act on it and you are not notified.' })
    deps.log.info('inbound set aside', { userId, id: stored.id, reason, senderDomain: domainOf(mail.from) })
    return { ...outcome, duplicate: false }
  }

  const brokerId = ref ? brokerOfRef.get(ref) : undefined
  if (provisional && brokerId) await deps.store.noteSenderDomain(brokerId, domainOf(mail.from), 'mail')
  if (verdict.ok) {
    const brokerName = psRef ? 'a people-search site' : (BROKERS.get(brokerId ?? '')?.name ?? 'the broker')
    await deps.store.addEvent(userId, {
      actor: 'broker',
      kind: psRef ? 'ps_mail_received' : provisional ? 'mail_received_new_sender' : 'mail_received',
      ref: psRef ? null : ref,
      summary: provisional ? `A reply about ${brokerName} arrived from an address not seen for them before. Your agent reads it; it cannot close the request until Sepia has checked that address.` : `Reply from ${brokerName}`,
      data: { messageId: stored.id, via: verdict.via, senderDomain: domainOf(mail.from) },
    })
  }
  // Mail that names a request but failed the check also starts a turn: code (not a model) asks the person about it.
  await deps.jobs.enqueueTurn(userId, { type: 'inbound', messageId: stored.id })
  deps.log.info('inbound stored', { userId, id: stored.id, ref, authentic: verdict.ok, reason })
  return { ...outcome, duplicate: false }
}

/** dev: a reply as the broker would send it — from its own domain, SPF/DKIM pass, threaded on our last letter. */
export async function buildDevReply(deps: Deps, userId: string, input: { ref: string; text: string; from?: string }): Promise<InboundMail | null> {
  const [request, customer] = await Promise.all([deps.store.getRequest(userId, input.ref), deps.store.getCustomer(userId)])
  if (!request || !customer?.mailbox) return null
  const broker = BROKERS.get(request.brokerId)
  const domain = broker?.domains[0] ?? 'broker.example'
  const from = input.from ?? (broker?.email && broker.email.endsWith('@' + domain) ? broker.email : `privacy@${domain}`)
  const last = await deps.store.lastOutbound(userId, request.ref)
  const subject = last ? (last.subject.startsWith('Re:') ? last.subject : `Re: ${last.subject}`) : `Re: Your privacy request [${request.ref}]`
  const messageId = `<dev-${randomUUID()}@${domain}>`
  const receivedAt = Date.now()
  const headers = [
    `From: ${from}`,
    `To: ${customer.mailbox}`,
    `Subject: ${subject}`,
    `Message-ID: ${messageId}`,
    ...(last ? [`In-Reply-To: ${last.messageId}`, `References: ${last.messageId}`] : []),
    `Date: ${new Date(receivedAt).toUTCString()}`,
    `Authentication-Results: dev.sepia; spf=pass smtp.mailfrom=${domain}; dkim=pass header.d=${domain}`,
    'Content-Type: text/plain; charset=utf-8',
  ]
  return {
    to: customer.mailbox,
    from,
    subject,
    text: input.text,
    messageId,
    ...(last ? { inReplyTo: last.messageId } : {}),
    references: last ? [last.messageId] : [],
    spf: 'pass',
    dkim: 'pass',
    receivedAt,
    raw: headers.join('\r\n') + '\r\n\r\n' + input.text,
  }
}
