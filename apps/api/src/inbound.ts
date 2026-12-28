// Inbound mail pipeline, shared by mail-poll (pull drivers), POST /api/inbound/ses (push) and POST /api/dev/reply:
// find the customer by mailbox → core.authenticate() against our sent Message-IDs and the broker's domains → store
// with the verdict → activity event → enqueue an agent turn { type: 'inbound' }.
//
// What becomes of a message:
// - verified (signed, on our thread or reference, from a domain accepted for that broker): the agent reads it.
// - provisional (signed and on our thread, from a domain not seen for that broker): the agent reads it, nothing it
//   says can close a request, and the domain goes on the operator's list to approve once for everyone.
// - signed mail from a broker's own domain with no reference: it belongs to that customer's one open request for that
//   broker when that request is with the broker's web form or confirmation link, or when the subject reads like a
//   privacy desk's (core `requestForSender`). The broker's newsletters and offers do not.
// - it names one of the customer's requests but fails the check: kept under that request so they can read it. The
//   agent never sees it; they are asked once whether it is genuine.
// - anything else is junk: stored so they can read it, never acted on, no card, no notification, no agent run.
// - a virus (the receiving provider's verdict) is dropped unstored, whoever sent it.
// - spam (the same provider's verdict) is only a hint. A message of the first four kinds is kept whatever the
//   provider thinks of it: a real reply must not vanish. Junk marked spam is dropped unstored, except from a known
//   broker's domain: that is kept set aside with the reason `spam`, so the operator's report shows the domain.

import { randomUUID } from 'node:crypto'
import type { InboundMail } from '@sepia/contracts'
import { authenticate, domainOf, refsIn, requestForSender, type Authenticity, type Broker } from '@sepia/core'
import { PROVISIONAL } from '@sepia/db'
import { peopleSearchSites } from '@sepia/broker-data/people-search'
import { formRequestFor } from '@sepia/agent'
import { parseBounce } from '@sepia/mail'
import { handleMailEvent } from './mail-events.ts'
import { wakeCase } from './case-removal.ts'
import { peopleSearchRefFor } from './people-search.ts'
import { isReviewMailbox } from './review-ids.ts'
import { BROKERS } from './views.ts'
import type { Deps } from './wiring.ts'

export type InboundOutcome =
  | { status: 'unknown_mailbox' }
  | { status: 'discarded' }
  | { status: 'ignored' }
  | { status: 'bounce'; userId: string; ref: string; permanent: boolean }
  | { status: 'stored'; userId: string; id: string; ref: string | null; authentic: boolean; reason?: string; duplicate: boolean }

/** Junk gets one line in the activity feed at most this often. */
const DIGEST_EVERY_MS = 7 * 86_400_000

/** A broker with the sender domains the operator approved added to its own. */
export function withApproved<B extends Broker>(broker: B, approved: ReadonlyMap<string, readonly string[]>): B {
  const extra = approved.get(broker.id)
  return extra?.length ? { ...broker, domains: [...new Set([...broker.domains, ...extra])] } : broker
}

/** `auth_reason` of junk the receiving provider marked spam that was kept because it came from a broker's domain. */
export const SPAM = 'spam'

let brokerDomains: ReadonlySet<string> | undefined
/** True when the address is on a domain (or a subdomain of one) listed for any broker or people-search site. */
function fromKnownBroker(address: string, approved: ReadonlyMap<string, readonly string[]>): boolean {
  brokerDomains ??= new Set([...BROKERS.values(), ...peopleSearchSites].flatMap((b) => b.domains.map((d) => d.toLowerCase())))
  const extra = new Set([...approved.values()].flat())
  const labels = domainOf(address).split('.')
  return labels.some((_, i) => i < labels.length - 1 && (brokerDomains!.has(labels.slice(i).join('.')) || extra.has(labels.slice(i).join('.'))))
}

export async function handleInbound(deps: Deps, mail: InboundMail): Promise<InboundOutcome> {
  // The mailbox of a deleted profile: drop the mail without storing or logging anything about it.
  if (await deps.store.isMailboxTombstoned(mail.to)) {
    deps.log.info('inbound mail for a deleted mailbox dropped')
    return { status: 'discarded' }
  }
  // A virus is never kept, whoever sent it.
  if (mail.virus) {
    deps.log.info('inbound mail with a virus dropped', { fromDomain: domainOf(mail.from) })
    return { status: 'discarded' }
  }
  // The store reviewers' demo account holds made-up mail only: a stranger must not be able to put something in front of them.
  if (isReviewMailbox(mail.to)) {
    deps.log.info('inbound mail for the demo account dropped')
    return { status: 'discarded' }
  }
  const customer = await deps.store.findCustomerByMailbox(mail.to)
  if (!customer) {
    deps.log.warn('inbound mail for unknown mailbox', { toDomain: domainOf(mail.to) })
    return { status: 'unknown_mailbox' }
  }
  const userId = customer.userId
  // A dependent removed from their household: the person who managed them said stop. Nothing new is collected about
  // them while their data waits to be deleted or restored (household.ts).
  if (deps.env.mode !== 'self' && userId.startsWith('prf_') && (await deps.store.isRemovedDependent(userId))) {
    deps.log.info('inbound mail for a removed dependent dropped')
    return { status: 'discarded' }
  }
  const [sent, requests, approved] = await Promise.all([deps.store.sentMessageIds(userId), deps.store.listRequests(userId), deps.store.approvedDomains()])
  const brokerOfRef = new Map(requests.map((r) => [r.ref, r.brokerId]))
  const brokerFor = (ref: string): Broker | undefined => {
    const b = BROKERS.get(brokerOfRef.get(ref) ?? '')
    return b && withApproved(b, approved)
  }

  const meta = { from: mail.from, subject: mail.subject, references: mail.references, spf: mail.spf, dkim: mail.dkim, ...(mail.inReplyTo ? { inReplyTo: mail.inReplyTo } : {}) }
  let letterVerdict: Authenticity | { ok: true; ref: string; via: 'sender' | 'form_reference' | 'form_sender'; provisional?: false } = authenticate(meta, sent, brokerFor)
  // Not about a letter: maybe a people-search site confirming an opt-out we submitted (sender, SPF/DKIM and a
  // pending opt-out on that site are all checked). Tagged `ps-<listingId>`; the agent may open its link.
  const psRef = !letterVerdict.ok && letterVerdict.reason === 'no_reference' ? await peopleSearchRefFor(deps, userId, mail) : null
  // Or a broker answering a web form we submitted. A form has no letter to thread on, so the mail is matched by the
  // reference typed into the form, or by the sender's own domain plus a form this customer sent that broker (SPF or
  // DKIM must pass, and an ambiguous match is no match). It then goes through the same classification as a reply.
  if (!psRef && !letterVerdict.ok && letterVerdict.reason === 'no_reference') {
    const byId = (id: string) => {
      const b = BROKERS.get(id)
      return b && withApproved(b, approved)
    }
    const formMatch = formRequestFor(mail, requests, byId, await deps.store.formAttempts(userId))
    // No form of ours behind it either, but signed mail from a broker's own domain: a request waiting on its form or
    // its confirmation link, or a privacy desk's new thread.
    const bySender = formMatch ? undefined : requestForSender(meta, requests, brokerFor)
    if (formMatch) letterVerdict = { ok: true, ...formMatch }
    else if (bySender) letterVerdict = { ok: true, ref: bySender, via: 'sender' }
  }
  const verdict = psRef ? ({ ok: true, ref: psRef, via: 'people_search' } as const) : letterVerdict
  const provisional = verdict.ok && 'provisional' in verdict && verdict.provisional === true
  // Mail that fails the check but names exactly one of this customer's own requests keeps that reference: it is shown
  // under the request (marked as not verified), and they can vouch for it.
  const named = verdict.ok ? [] : verdict.refs.filter((r) => brokerOfRef.has(r))
  const ref = verdict.ok ? verdict.ref : named.length === 1 ? named[0]! : null
  let reason: string | undefined = verdict.ok ? (provisional ? PROVISIONAL : undefined) : verdict.reason

  // The provider's spam verdict only decides about junk: mail that passed the check, or names one of their requests,
  // was kept above whatever it says. Junk so marked is dropped unstored, unless a broker's own domain sent it.
  if (mail.spam && !verdict.ok && !ref) {
    if (!fromKnownBroker(mail.from, approved)) {
      deps.log.info('inbound junk marked spam by the provider dropped', { fromDomain: domainOf(mail.from) })
      return { status: 'discarded' }
    }
    reason = SPAM
  }

  // A mailbox we only read has no provider webhook to report a dead address: the failure notice arrives as mail
  // (self mode always; any setup without mail events). One that names a letter this mailbox sent is handled like a
  // provider bounce. It is not a reply, so it is not stored and the agent never reads it. A notice is signed by the
  // mail provider that wrote it and threads on our letter, so the sender check takes it for a reply from an address
  // not seen for the broker before (provisional): it is looked at here before that is believed.
  if ((!verdict.ok || provisional) && !deps.mailEvents) {
    const bounced = await bounceNotice(deps, userId, mail, sent)
    if (bounced) return bounced
  }

  // Self mode reads the person's own inbox. Their private mail is none of our business: keep only mail that names one
  // of their requests or comes from a known broker domain, and never store or log anything else.
  if (deps.env.mode === 'self' && !verdict.ok && !refsIn(mail.subject).length) {
    if (!fromKnownBroker(mail.from, approved)) return { status: 'ignored' }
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
  // A site's confirmation is opened by the person's case, where they have one.
  if (psRef) await wakeCase(deps, userId)
  deps.log.info('inbound stored', { userId, id: stored.id, ref, authentic: verdict.ok, reason })
  return { ...outcome, duplicate: false }
}

/**
 * A delivery failure notice about one of this mailbox's own letters, or null. The notice is only believed when it
 * names a Message-ID this mailbox sent: handleMailEvent checks the mailbox and that id again before anything changes.
 */
async function bounceNotice(deps: Deps, userId: string, mail: InboundMail, sent: ReadonlyMap<string, string>): Promise<InboundOutcome | null> {
  const report = await parseBounce(mail.raw).catch(() => null)
  const messageId = report?.messageIds.find((id) => sent.has(id))
  if (!report || !messageId) return null
  const outcome = await handleMailEvent(deps, {
    type: 'bounce',
    provider: 'dsn',
    messageId,
    from: mail.to,
    recipient: report.recipient ?? '',
    permanent: report.permanent,
    at: mail.receivedAt,
    detail: report.detail,
    stream: null,
  })
  if (outcome.status === 'unmatched') return null
  return { status: 'bounce', userId, ref: outcome.ref, permanent: report.permanent }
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
